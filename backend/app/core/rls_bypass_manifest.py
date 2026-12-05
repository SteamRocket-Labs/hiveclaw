"""Static, expiring authorization manifest for every RLS bypass callsite.

The allowlist records each enclosing function, reason, and coarse model access.
A companion AST fingerprint covers complete direct scopes and discoverable
contextmanager consumers, so predicate or write widening requires review.
"""

from __future__ import annotations

import ast
import hashlib
from dataclasses import dataclass
from datetime import date
from pathlib import Path


@dataclass(frozen=True, slots=True)
class RLSBypassCallsite:
    file: str
    function: str
    reason_expression: str
    allowed_query_fields: tuple[str, ...]

    @property
    def signature(self) -> tuple[str, str, str, tuple[str, ...]]:
        return (self.file, self.function, self.reason_expression, self.allowed_query_fields)


@dataclass(frozen=True, slots=True)
class RLSBypassGrant(RLSBypassCallsite):
    owner: str
    expires_on: date


def _call_name(node: ast.Call) -> str:
    if isinstance(node.func, ast.Name):
        return node.func.id
    if isinstance(node.func, ast.Attribute):
        return node.func.attr
    return ""


def _decorator_name(node: ast.expr) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return node.attr
    return ""


def _exact_scope_source(source: str, node: ast.AST) -> str:
    """Return the exact reviewed source without Python-version-specific AST serialization."""
    segment = ast.get_source_segment(source, node)
    if segment is None:
        raise ValueError("Unable to recover audited bypass scope source")
    return segment


class RLSBypassStaticAnalysisError(ValueError):
    """The reviewed bypass capability escaped the supported static contract."""


@dataclass(slots=True)
class _ParsedModule:
    name: str
    path: Path
    source: str
    tree: ast.Module
    parents: dict[ast.AST, ast.AST]
    bindings: dict[str, str]


@dataclass(slots=True)
class _FunctionSource:
    module: _ParsedModule
    qualname: str
    node: ast.FunctionDef | ast.AsyncFunctionDef

    @property
    def canonical_name(self) -> str:
        return f"{self.module.name}.{self.qualname}"


class _RLSBypassAnalyzer:
    _BYPASS_CANONICAL = "app.database.enter_rls_bypass"

    def __init__(self, app_root: Path):
        self.app_root = app_root
        self.modules: dict[str, _ParsedModule] = {}
        self.functions: dict[str, _FunctionSource] = {}
        self.function_by_node: dict[ast.AST, _FunctionSource] = {}
        self.classes: set[str] = set()
        self.class_sources: dict[str, tuple[_ParsedModule, ast.ClassDef]] = {}
        self.instances: dict[str, str] = {}
        self._digest_entries: set[str] = set()
        self._analysis_visits: set[tuple[str, tuple[str, ...], tuple[str, ...], int]] = set()
        self._load_sources()
        self.wrapper_functions = self._discover_wrapper_functions()
        self.direct_calls = self._validate_bypass_calls()
        self._collect_scopes_and_capability_flows()

    def _error(self, module: _ParsedModule, node: ast.AST, message: str) -> RLSBypassStaticAnalysisError:
        relative = module.path.relative_to(self.app_root.parent).as_posix()
        return RLSBypassStaticAnalysisError(f"{relative}:{getattr(node, 'lineno', '?')}: {message}")

    def _load_sources(self) -> None:
        for path in sorted(self.app_root.rglob("*.py")):
            source = path.read_text(encoding="utf-8")
            tree = ast.parse(source, filename=str(path))
            relative = path.relative_to(self.app_root).with_suffix("")
            module_name = ".".join((self.app_root.name, *relative.parts))
            if module_name.endswith(".__init__"):
                module_name = module_name.removesuffix(".__init__")
            parents: dict[ast.AST, ast.AST] = {}
            for node in ast.walk(tree):
                for child in ast.iter_child_nodes(node):
                    parents[child] = node
            module = _ParsedModule(
                name=module_name,
                path=path,
                source=source,
                tree=tree,
                parents=parents,
                bindings={},
            )
            self.modules[module_name] = module

        for module in self.modules.values():
            self._collect_bindings(module)
            self._collect_definitions(module, module.tree.body, ())
        for module in self.modules.values():
            self._collect_instances(module)

    def _relative_import_module(self, module_name: str, imported: str | None, level: int) -> str:
        if not level:
            return imported or ""
        package = module_name.split(".")[:-1]
        if level > 1:
            package = package[: -(level - 1)]
        suffix = imported.split(".") if imported else []
        return ".".join((*package, *suffix))

    def _bind(self, module: _ParsedModule, local: str, canonical: str, node: ast.AST) -> None:
        previous = module.bindings.get(local)
        if previous is not None and previous != canonical:
            if self._BYPASS_CANONICAL in {previous, canonical}:
                raise self._error(module, node, f"ambiguous RLS bypass import binding {local!r}")
            module.bindings[local] = ""
            return
        module.bindings[local] = canonical

    def _collect_bindings(self, module: _ParsedModule) -> None:
        for node in ast.walk(module.tree):
            if isinstance(node, ast.ImportFrom):
                base = self._relative_import_module(module.name, node.module, node.level)
                for alias in node.names:
                    local = alias.asname or alias.name
                    self._bind(module, local, f"{base}.{alias.name}" if base else alias.name, node)
            elif isinstance(node, ast.Import):
                for alias in node.names:
                    local = alias.asname or alias.name.split(".")[0]
                    canonical = alias.name if alias.asname else alias.name.split(".")[0]
                    self._bind(module, local, canonical, node)

    def _collect_definitions(self, module: _ParsedModule, body: list[ast.stmt], prefix: tuple[str, ...]) -> None:
        for node in body:
            if isinstance(node, ast.ClassDef):
                qualname = ".".join((*prefix, node.name))
                canonical = f"{module.name}.{qualname}"
                self.classes.add(canonical)
                self.class_sources[canonical] = (module, node)
                self._collect_definitions(module, node.body, (*prefix, node.name))
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                qualname = ".".join((*prefix, node.name))
                function = _FunctionSource(module=module, qualname=qualname, node=node)
                self.functions[function.canonical_name] = function
                self.function_by_node[node] = function
                self._collect_definitions(module, node.body, (*prefix, node.name))

    def _collect_instances(self, module: _ParsedModule) -> None:
        for node in module.tree.body:
            if not isinstance(node, (ast.Assign, ast.AnnAssign)) or not isinstance(node.value, ast.Call):
                continue
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            owner = self._resolve_class(module, node.value.func)
            if owner is None:
                continue
            for target in targets:
                if isinstance(target, ast.Name):
                    self.instances[f"{module.name}.{target.id}"] = owner

    def _canonical_expr(self, module: _ParsedModule, node: ast.expr) -> str | None:
        if isinstance(node, ast.Name):
            return module.bindings.get(node.id, node.id)
        if isinstance(node, ast.Attribute):
            base = self._canonical_expr(module, node.value)
            return f"{base}.{node.attr}" if base else None
        return None

    def _nearest_class(self, function: _FunctionSource | None) -> str | None:
        if function is None:
            return None
        parts = function.qualname.split(".")[:-1]
        while parts:
            candidate = f"{function.module.name}.{'.'.join(parts)}"
            if candidate in self.classes:
                return candidate
            parts.pop()
        return None

    def _resolve_class(self, module: _ParsedModule, node: ast.expr) -> str | None:
        canonical = self._canonical_expr(module, node)
        if canonical in self.classes:
            return canonical
        local = f"{module.name}.{canonical}" if canonical else None
        return local if local in self.classes else None

    def _resolve_local_instance(
        self,
        module: _ParsedModule,
        function: _FunctionSource | None,
        name: str,
    ) -> str | None:
        if function is None:
            return None
        owners: set[str] = set()
        found = False
        for node in self._runtime_nodes(function.node.body):
            if not isinstance(node, (ast.Assign, ast.AnnAssign)):
                continue
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            if not any(isinstance(target, ast.Name) and target.id == name for target in targets):
                continue
            found = True
            if not isinstance(node.value, ast.Call):
                return None
            owner = self._resolve_class(module, node.value.func)
            if owner is None:
                return None
            owners.add(owner)
        return next(iter(owners)) if found and len(owners) == 1 else None

    def _resolve_function(
        self,
        module: _ParsedModule,
        node: ast.expr,
        current: _FunctionSource | None,
    ) -> str | None:
        if isinstance(node, ast.Name):
            canonical = module.bindings.get(node.id)
            if canonical in self.functions:
                return canonical
            if canonical == self._BYPASS_CANONICAL or (canonical is None and node.id == "enter_rls_bypass"):
                return self._BYPASS_CANONICAL
            if current is not None:
                parts = current.qualname.split(".")
                for end in range(len(parts), 0, -1):
                    candidate = f"{module.name}.{'.'.join((*parts[:end], node.id))}"
                    if candidate in self.functions:
                        return candidate
            candidate = f"{module.name}.{node.id}"
            return candidate if candidate in self.functions else None
        if isinstance(node, ast.Attribute):
            if isinstance(node.value, ast.Name) and node.value.id in {"self", "cls"}:
                owner = self._nearest_class(current)
                candidate = f"{owner}.{node.attr}" if owner else None
                return candidate if candidate in self.functions else None
            if isinstance(node.value, ast.Call):
                owner = self._resolve_class(module, node.value.func)
                candidate = f"{owner}.{node.attr}" if owner else None
                return candidate if candidate in self.functions else None
            canonical = self._canonical_expr(module, node)
            if canonical == self._BYPASS_CANONICAL:
                return canonical
            value_name = self._canonical_expr(module, node.value) or ""
            instance_owner = self.instances.get(value_name) or self.instances.get(f"{module.name}.{value_name}")
            if instance_owner is None and isinstance(node.value, ast.Name):
                instance_owner = self._resolve_local_instance(module, current, node.value.id)
            if instance_owner is not None:
                candidate = f"{instance_owner}.{node.attr}"
                return candidate if candidate in self.functions else None
            return canonical if canonical in self.functions else None
        return None

    def _enclosing_function(self, module: _ParsedModule, node: ast.AST) -> _FunctionSource | None:
        current = node
        while current in module.parents:
            current = module.parents[current]
            if isinstance(current, (ast.FunctionDef, ast.AsyncFunctionDef)):
                return self.function_by_node.get(current)
        return None

    def _is_dynamic_bypass_lookup(self, module: _ParsedModule, node: ast.AST) -> bool:
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "getattr"
            and len(node.args) >= 2
            and self._canonical_expr(module, node.args[0]) == "app.database"
            and isinstance(node.args[1], ast.Constant)
            and node.args[1].value == "enter_rls_bypass"
        ):
            return True
        if not isinstance(node, ast.Subscript):
            return False
        key = node.slice
        if not isinstance(key, ast.Constant) or key.value != "enter_rls_bypass":
            return False
        if self._canonical_expr(module, node.value) in {
            "app.database",
            "app.database.__dict__",
        }:
            return True
        return bool(
            isinstance(node.value, ast.Call)
            and isinstance(node.value.func, ast.Name)
            and node.value.func.id == "vars"
            and node.value.args
            and self._canonical_expr(module, node.value.args[0]) == "app.database"
        )

    def _context_item(
        self, module: _ParsedModule, call: ast.Call
    ) -> tuple[ast.With | ast.AsyncWith, ast.withitem] | None:
        parent = module.parents.get(call)
        if not isinstance(parent, ast.withitem) or parent.context_expr is not call:
            return None
        owner = module.parents.get(parent)
        if not isinstance(owner, (ast.With, ast.AsyncWith)):
            return None
        return owner, parent

    def _is_contextmanager(self, function: _FunctionSource) -> bool:
        return any(
            _decorator_name(decorator) in {"contextmanager", "asynccontextmanager"}
            for decorator in function.node.decorator_list
        ) and any(isinstance(node, (ast.Yield, ast.YieldFrom)) for node in ast.walk(function.node))

    def _discover_wrapper_functions(self) -> set[str]:
        candidates = {name for name, function in self.functions.items() if self._is_contextmanager(function)}
        wrappers: set[str] = set()
        changed = True
        while changed:
            changed = False
            for name in candidates - wrappers:
                function = self.functions[name]
                for node in ast.walk(function.node):
                    if not isinstance(node, ast.Call) or self._context_item(function.module, node) is None:
                        continue
                    target = self._resolve_function(function.module, node.func, function)
                    if target == self._BYPASS_CANONICAL or target in wrappers:
                        wrappers.add(name)
                        changed = True
                        break
        return wrappers

    def _validate_bypass_calls(self) -> list[tuple[_ParsedModule, ast.Call]]:
        direct_calls: list[tuple[_ParsedModule, ast.Call]] = []
        for module in self.modules.values():
            for node in ast.walk(module.tree):
                if self._is_dynamic_bypass_lookup(module, node):
                    raise self._error(module, node, "dynamic RLS bypass lookup is unsupported")
                if not isinstance(node, ast.Call):
                    continue
                current = self._enclosing_function(module, node)
                target = self._resolve_function(module, node.func, current)
                if target != self._BYPASS_CANONICAL and target not in self.wrapper_functions:
                    continue
                if self._context_item(module, node) is None:
                    raise self._error(module, node, "RLS bypass callable must be the direct context expression")
                if target == self._BYPASS_CANONICAL:
                    direct_calls.append((module, node))

        protected = {self._BYPASS_CANONICAL, *self.wrapper_functions}
        for module in self.modules.values():
            for node in ast.walk(module.tree):
                if not isinstance(node, (ast.Name, ast.Attribute)):
                    continue
                parent = module.parents.get(node)
                if isinstance(parent, ast.Attribute) and parent.value is node:
                    continue
                current = self._enclosing_function(module, node)
                target = self._resolve_function(module, node, current)
                if target not in protected:
                    continue
                if isinstance(parent, ast.Call) and parent.func is node:
                    continue
                if target in self.wrapper_functions and isinstance(parent, ast.keyword):
                    call = module.parents.get(parent)
                    if (
                        isinstance(call, ast.Call)
                        and self._resolve_function(module, call.func, current) in self.functions
                    ):
                        continue
                raise self._error(module, node, "RLS bypass callable alias or dynamic escape is unsupported")
        return direct_calls

    def _add_function_digest(self, function: _FunctionSource) -> None:
        self._digest_entries.add(
            "\0".join(
                (
                    function.module.path.relative_to(self.app_root.parent).as_posix(),
                    function.qualname,
                    _exact_scope_source(function.module.source, function.node),
                )
            )
        )
        # Module globals and import bindings can change the meaning of a reviewed
        # helper without changing its function body, so review the containing module too.
        self._digest_entries.add(
            "\0".join(
                (
                    function.module.path.relative_to(self.app_root.parent).as_posix(),
                    "<module-source>",
                    function.module.source,
                )
            )
        )

    def _add_class_digest(self, canonical_name: str) -> None:
        module, node = self.class_sources[canonical_name]
        self._digest_entries.add(
            "\0".join(
                (
                    module.path.relative_to(self.app_root.parent).as_posix(),
                    canonical_name.removeprefix(f"{module.name}."),
                    _exact_scope_source(module.source, node),
                )
            )
        )
        self._digest_entries.add(
            "\0".join(
                (
                    module.path.relative_to(self.app_root.parent).as_posix(),
                    "<module-source>",
                    module.source,
                )
            )
        )

    def _parameter_taints(
        self,
        module: _ParsedModule,
        call: ast.Call,
        function: _FunctionSource,
        tainted_names: set[str],
    ) -> set[str]:
        positional = [*function.node.args.posonlyargs, *function.node.args.args]
        if isinstance(call.func, ast.Attribute) and positional and positional[0].arg in {"self", "cls"}:
            positional = positional[1:]
        tainted: set[str] = set()
        for index, argument in enumerate(call.args):
            hits = {name for name in tainted_names if self._capability_value_escape(argument, {name})}
            if not hits:
                continue
            if not isinstance(argument, ast.Name) or argument.id not in tainted_names or index >= len(positional):
                raise self._error(module, argument, "RLS bypass capability cannot be wrapped in a dynamic argument")
            tainted.add(positional[index].arg)
        keyword_parameters = {argument.arg for argument in (*positional, *function.node.args.kwonlyargs)}
        for keyword in call.keywords:
            hits = {name for name in tainted_names if self._capability_value_escape(keyword.value, {name})}
            if not hits:
                continue
            if (
                keyword.arg is None
                or keyword.arg not in keyword_parameters
                or not isinstance(keyword.value, ast.Name)
                or keyword.value.id not in tainted_names
            ):
                raise self._error(module, keyword.value, "RLS bypass capability cannot use **kwargs or containers")
            tainted.add(keyword.arg)
        return tainted

    def _runtime_nodes(self, body: list[ast.stmt]):
        stack: list[ast.AST] = list(reversed(body))
        while stack:
            node = stack.pop()
            yield node
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
                continue
            stack.extend(reversed(list(ast.iter_child_nodes(node))))

    def _contains_capability_reference(self, node: ast.AST, names: set[str]) -> bool:
        return any(isinstance(item, ast.Name) and item.id in names for item in ast.walk(node))

    def _capability_value_escape(self, node: ast.AST, names: set[str]) -> bool:
        if isinstance(node, ast.Name):
            return node.id in names
        if isinstance(node, ast.Attribute):
            return self._capability_value_escape(node.value, names)
        if isinstance(node, ast.Subscript):
            return self._capability_value_escape(node.value, names)
        if isinstance(node, (ast.Tuple, ast.List, ast.Set)):
            return any(self._capability_value_escape(item, names) for item in node.elts)
        if isinstance(node, ast.Dict):
            return any(
                self._capability_value_escape(item, names) for item in (*node.keys, *node.values) if item is not None
            )
        if isinstance(node, (ast.Starred, ast.Lambda)):
            return self._contains_capability_reference(node, names)
        if isinstance(node, ast.IfExp):
            return self._capability_value_escape(node.body, names) or self._capability_value_escape(node.orelse, names)
        if isinstance(node, ast.BoolOp):
            return any(self._capability_value_escape(item, names) for item in node.values)
        return False

    def _analyze_function_capabilities(
        self,
        function: _FunctionSource,
        *,
        session_names: set[str],
        factory_names: set[str],
    ) -> None:
        body_line = function.node.body[0].lineno if function.node.body else function.node.lineno
        visit = (function.canonical_name, tuple(sorted(session_names)), tuple(sorted(factory_names)), body_line)
        if visit in self._analysis_visits:
            return
        self._analysis_visits.add(visit)
        self._add_function_digest(function)
        module = function.module

        for node in self._runtime_nodes(function.node.body):
            if isinstance(node, (ast.Return, ast.Yield, ast.YieldFrom)) and node.value is not None:
                if self._capability_value_escape(node.value, session_names | factory_names):
                    if (
                        isinstance(node, ast.Yield)
                        and function.canonical_name in self.wrapper_functions
                        and isinstance(node.value, ast.Name)
                        and node.value.id in session_names
                    ):
                        continue
                    raise self._error(module, node, "RLS bypass capability cannot be returned or yielded")
            if isinstance(node, (ast.Assign, ast.AnnAssign, ast.NamedExpr)):
                value = getattr(node, "value", None)
                if value is not None and self._capability_value_escape(value, session_names | factory_names):
                    raise self._error(module, node, "RLS bypass capability aliases are unsupported")
            if not isinstance(node, ast.Call):
                continue

            if isinstance(node.func, ast.Name) and node.func.id in factory_names:
                context = self._context_item(module, node)
                if context is None:
                    raise self._error(module, node, "RLS bypass session factory must be used directly by with")
                scope, item = context
                if not isinstance(item.optional_vars, ast.Name):
                    raise self._error(module, item, "RLS bypass session factory must bind one simple name")
                self._analyze_statements(
                    module,
                    self._enclosing_function(module, scope),
                    scope.body,
                    {item.optional_vars.id},
                )
                continue

            tainted_arguments = {
                name
                for argument in (*node.args, *(keyword.value for keyword in node.keywords))
                for name in session_names | factory_names
                if self._capability_value_escape(argument, {name})
            }
            if not tainted_arguments:
                continue
            if isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name):
                if node.func.value.id in session_names and not any(
                    name in session_names | factory_names for name in tainted_arguments if name != node.func.value.id
                ):
                    continue
            if (
                isinstance(node.func, ast.Name)
                and node.func.id == "getattr"
                and len(node.args) >= 2
                and isinstance(node.args[0], ast.Name)
                and node.args[0].id in session_names
                and isinstance(node.args[1], ast.Constant)
                and isinstance(node.args[1].value, str)
            ):
                # Exact attribute introspection stays inside the already-digested
                # helper module; dynamic names and capability export still fail closed.
                continue
            if (
                isinstance(node.func, ast.Name)
                and node.func.id in {"hasattr", "isinstance"}
                and (
                    node.func.id != "hasattr"
                    or (
                        len(node.args) >= 2
                        and isinstance(node.args[1], ast.Constant)
                        and isinstance(node.args[1].value, str)
                    )
                )
            ):
                continue
            owner = self._resolve_class(module, node.func)
            if owner is not None:
                parent = module.parents.get(node)
                targets = (
                    parent.targets
                    if isinstance(parent, ast.Assign)
                    else [parent.target]
                    if isinstance(parent, ast.AnnAssign)
                    else []
                )
                if len(targets) != 1 or not isinstance(targets[0], ast.Name):
                    raise self._error(module, node, "RLS bypass session-backed object must bind one simple name")
                self._add_class_digest(owner)
                session_names.add(targets[0].id)
                continue
            target = self._resolve_function(module, node.func, function)
            if target == self._BYPASS_CANONICAL:
                # Direct bypass scopes are validated and analyzed independently.
                # Re-entering one from a tainted helper must not traverse the
                # contextmanager implementation as if it were an ordinary callback.
                continue
            if target is None or target not in self.functions:
                raise self._error(module, node, "RLS bypass session reached an unresolved callback")
            target_function = self.functions[target]
            session_parameters = self._parameter_taints(module, node, target_function, session_names)
            factory_parameters = self._parameter_taints(module, node, target_function, factory_names)
            self._analyze_function_capabilities(
                target_function,
                session_names=session_parameters,
                factory_names=factory_parameters,
            )

    def _analyze_statements(
        self,
        module: _ParsedModule,
        function: _FunctionSource | None,
        body: list[ast.stmt],
        session_names: set[str],
    ) -> None:
        if function is None:
            raise self._error(module, body[0] if body else module.tree, "module-level bypass scope is unsupported")
        synthetic = _FunctionSource(module=module, qualname=function.qualname, node=function.node)
        original_body = synthetic.node.body
        synthetic.node.body = body
        try:
            self._analyze_function_capabilities(synthetic, session_names=session_names, factory_names=set())
        finally:
            synthetic.node.body = original_body

    def _collect_scopes_and_capability_flows(self) -> None:
        protected = {self._BYPASS_CANONICAL, *self.wrapper_functions}
        for module in self.modules.values():
            for scope in (node for node in ast.walk(module.tree) if isinstance(node, (ast.With, ast.AsyncWith))):
                for item in scope.items:
                    if not isinstance(item.context_expr, ast.Call):
                        continue
                    function = self._enclosing_function(module, scope)
                    target = self._resolve_function(module, item.context_expr.func, function)
                    if target not in protected:
                        continue
                    self._digest_entries.add(
                        "\0".join(
                            (
                                module.path.relative_to(self.app_root.parent).as_posix(),
                                function.qualname if function else "<module>",
                                _exact_scope_source(module.source, scope),
                            )
                        )
                    )
                    if item.optional_vars is not None and not isinstance(item.optional_vars, ast.Name):
                        raise self._error(module, item, "RLS bypass scope must bind one simple name")
                    session_names: set[str] = set()
                    if target == self._BYPASS_CANONICAL:
                        if item.context_expr.args:
                            session_argument = item.context_expr.args[0]
                        else:
                            session_argument = next(
                                (keyword.value for keyword in item.context_expr.keywords if keyword.arg == "session"),
                                None,
                            )
                        if isinstance(session_argument, ast.Name):
                            session_names.add(session_argument.id)
                        elif session_argument is not None:
                            raise self._error(
                                module,
                                session_argument,
                                "RLS bypass session argument must be one simple name",
                            )
                    if isinstance(item.optional_vars, ast.Name):
                        session_names.add(item.optional_vars.id)
                    if session_names:
                        self._analyze_statements(module, function, scope.body, session_names)

        for module in self.modules.values():
            for node in ast.walk(module.tree):
                if not isinstance(node, ast.Call):
                    continue
                current = self._enclosing_function(module, node)
                target = self._resolve_function(module, node.func, current)
                if target is None or target not in self.functions:
                    continue
                wrapper_arguments: set[str] = set()
                for argument in (*node.args, *(keyword.value for keyword in node.keywords)):
                    resolved = (
                        self._resolve_function(module, argument, current) if isinstance(argument, ast.expr) else None
                    )
                    if resolved in self.wrapper_functions and isinstance(argument, (ast.Name, ast.Attribute)):
                        wrapper_arguments.add(argument.id if isinstance(argument, ast.Name) else argument.attr)
                if not wrapper_arguments:
                    continue
                if current is not None:
                    self._add_function_digest(current)
                factory_parameters = self._parameter_taints(module, node, self.functions[target], wrapper_arguments)
                self._analyze_function_capabilities(
                    self.functions[target],
                    session_names=set(),
                    factory_names=factory_parameters,
                )

    def fingerprint(self) -> str:
        return hashlib.sha256("\n".join(sorted(self._digest_entries)).encode("utf-8")).hexdigest()


def fingerprint_rls_bypass_scopes(app_root: Path) -> str:
    """Fingerprint exact bypass scopes and every statically tracked capability consumer."""
    return _RLSBypassAnalyzer(app_root).fingerprint()


# Reviewed normalized AST of direct bypass scopes and statically discoverable
# contextmanager consumers. Predicates, locks, ORM writes, and add() targets are included.
# 2026-09-07 reviewed refresh (SESSION-WORKER-RESTART-ROUND-001 correction):
# the whole-module capability consumers ``app/services/session_model_round.py``
# and ``app/services/session_round_obligation.py`` gained only tenant/session/
# run/round-scoped SELECT/COUNT reads (committed-lane fences, the read-only
# sealed-round resume receipt, dispatched-plan release) and the
# kernel/runtime modules gained the sealed-round replay contract — no new
# bypass authorization, scope, or callsite was introduced.
# 2026-09-07 final-replay-effects correction re-verified the same delta: set
# difference against HEAD is still exactly those two ``<module-source>``
# entries (584 total unchanged); the post-commit accounting/Stop-fence work
# (token_tracker keyed charge, web_chat_runtime settlement, kernel ledger,
# session_stop_hook transcript fence) added no bypass scope or callsite.
# 2026-09-07 final-replay-effects SECOND correction: per-round keyed charge
# identity (kernel usage-fold charge + token_tracker FOR NO KEY UPDATE
# serialization), settlement True/False/None truthfulness, the legacy unkeyed
# accounting marker, Stop-fence claim-superseded rejection, and the stale
# committed-lane fence again changed only those same two ``<module-source>``
# entries (584 total unchanged; ADDED 2 / REMOVED 2); no new bypass scope,
# authorization, or callsite.
#
# Third correction (worker-restart recovery/accounting): the charge lock-order
# fix (Tenant -> User -> Agent incl. autoflush ordering), the suppressed
# per-round ledger retry, the reconciled-root settlement validation, the
# Stop-fence compare-and-set, and the late-bound app.database session
# factories in the two terminal-boundary modules again changed only
# ``<module-source>`` entries (584 total unchanged; ADDED 4 / REMOVED 4:
# session_model_round, session_round_obligation, and the two boundary
# modules whose import moved from ``from app.database import ...`` to a
# late-bound module attribute); no new bypass scope, authorization, or
# callsite.
#
# Fourth correction (completed-run accounting + Stop/terminal lock order):
# the reachable completed-run token settlement with its pending receipt lane,
# the advisory-first Stop-fence CAS with a non-waiting claim re-read, the
# canonical advisory-first terminal-settlement entry, the probe/emit context
# alignment, and the token-tracker counter refresh changed only the same
# ``<module-source>`` entries (web_chat_runtime, session_stop_hook,
# turn_orchestrator, token_tracker, runtime_terminal_settlement); no new
# bypass scope, authorization, or callsite.
#
# Fifth correction (retry-lane durable enumeration, receipt merge base,
# row-first batch callers): the oldest-first receipt/pending enumeration and
# the receipt writer's populate_existing in web_chat_runtime, the killed→
# cancelled transcript lifecycle mapping in runtime_terminal_settlement, and
# the advisory-first batch ordering in agent_identity_lifecycle /
# user_offboarding_service plus the new chat_transcript.lock_transcript_sessions
# helper again changed only ``<module-source>``/function digests of those
# same modules (live 585 / HEAD 584; ADDED 12 / REMOVED 11, net +1 = the new
# lock_transcript_sessions function entry); the new code only takes sorted
# transaction-scoped advisory locks and plain SELECTs — no new bypass scope,
# authorization, or callsite.
#
# Sixth correction (advisory-first terminal lock order closed across
# consumers; keyset-paged retry lane with rotation): the new
# runtime_terminal_settlement.lock_runtime_task_batch_with_session_authority
# helper (savepoint-restart advisory-first batch locking) is the only net-new
# function entry (live 586 / HEAD 584; ADDED 2 / REMOVED 0 = the inherited
# chat_transcript.lock_transcript_sessions working-tree entry plus this
# helper); web_chat_runtime's keyset-paged retry lane, the advisory-first
# conversions in runtime_task_service / session_permission_runtime /
# workflow_runtime_service / runtime_reconciliation / business_task_runtime /
# session_model_round / runtime_budget_service / agent_identity_lifecycle /
# user_offboarding_service / scripts/reconcile_orphaned_trigger_runs and the
# maintained tests changed only ``<module-source>``/function digests of those
# same modules. The new code takes only sorted transaction-scoped advisory
# locks, SAVEPOINTs, and plain SELECTs — no new bypass scope, authorization,
# or callsite; the scanner was not weakened.
# Seventh + eighth correction (cleanup-recovery reachability, cursor/rank
# decoupling, recovery-attribution fixes): the one net-new bypass entry is
# app/core/permissions.py::load_deleted_agent_for_cleanup — a cleanup-only
# platform-admin lookup that mirrors _load_agent_for_user's exact boundary
# (live-Tenant join, selected-company equality, tenantless quarantine) but
# resolves ONLY already-soft-deleted rows with a plain SELECT on Agent; the
# DELETE/HR cleanup retry surfaces, the HR typed-conflict mapping, the
# settlement scan-cursor decoupling and the claim-service comment corrections
# changed only ``<module-source>``/function digests of those same modules. No
# new bypass authorization, callsite shape, or scanner weakening.
# 2026-09-10 integration with current main: deleted-agent inventory and HR
# cleanup recovery retain authenticated tenant/role/abandonment predicates.
# Only load_deleted_agent_for_cleanup adds a bypass callsite; the scanner and
# existing grants remain unchanged. Includes the candidate's formatted source.
# Full-suite correction: terminal runs cannot re-arm a committed model round;
# the existing exact tenant/run lookup is reused. HR cleanup keeps its result
# limit. No query widening, new bypass, or scanner changes in this correction.
# 2026-10-23 next-version refresh: complete current scopes and their authority,
# source and recovery consumers reviewed across 758 entries in 82 modules.
# 2026-11 G1 lifecycle retention: digital employees are never deleted, so the
# bot DELETE endpoint and its cleanup retry surface are gone; the
# load_deleted_agent_for_cleanup grant was removed together with its only
# callsite. No other bypass scope, authorization, or scanner change.
# Exact registered query shapes, scanner and expiry checks remain unchanged.
# Provider quota holds without reported usage remain pending reconciliation.
# Existing audited call signatures and grants remain unchanged.
# Context recovery releases bootstrap writes before history; its final scoped
# merge rechecks the current worker claim.
# Workspace glob observations reuse native directory evidence and its exact
# invocation binding. Existing tenant, owner and bypass query scopes are unchanged.
# 2026-10-29: reviewed 58 changed scope/source entries in 15 modules.
# Direct tenant pin bookkeeping preserves the existing dictionary and query scopes.
# Remote results commit their complete journal before current-reader consumption;
# only the independent reader detaches and finally restores the worker fence.
# Existing bypass query scopes and current source/actor checks remain unchanged.
# Ruff formatting preserves the complete ASTs of all changed consumers.
# Native file edits use the existing workspace receipt producer path. Only the
# content_input_receipts module-source entry changes; all 780 scope entries and
# 120 registered bypass callsites retain their query and authority boundaries.
# Local bridge list/presence projections now reflect authentication expiry.
# Only its module-source digest changes; all 780 entries, 120 callsites,
# authentication, query predicates and authority checks retain their boundaries.
# Telegram webhook operator: one read-only cross-tenant inventory scope;
# inactive or missing known companies are excluded before HTTP registration.
# A4b outbox return: reviewed source/scope deltas are limited to notification
# acknowledgements, approval projection and web runtime. Bypass calls are unchanged.
# Round 3 includes bounded active-origin retries and the existing notification uniqueness key.
# Merging A4s with main: each digest entry equals the reviewed main or A4s entry; no entry changed on both sides.
# G2b tool settings: reviewed shared assignment lock/permission helpers and
# sorted startup assignments; no bypass call or exception is added.
# Merging A4c with G2b preserves both reviewed entry sets; no entry changed on both sides.
# B6 preserves settled cancellation and unknown approval outcomes; merging B6 with main keeps each entry from one side.
# Merging A4c with B6 accepts the exact three-way module-source merge; no bypass scope changed on both sides.
# G3: preview and inventory lifecycle source updates only; merging G3 with main keeps each entry from one side.
# D4: one count-only bootstrap-status grant, token-only first admin and requester usage.
# Merging A4c with G3 keeps each entry from one side.
# Merging D4 with A4c keeps each entry from one side.
# Merging D4 with R2 and R3 accepts the exact three-way module-source merge; no bypass scope changed on both sides.
# D4 round 5 removes account disclosure and validates OIDC endpoint types; bypass grants and query shapes are unchanged.
# Merging D3 with main preserves both reviewed scope sets without changing authority.
# Merging D4 with D3 keeps each entry from one side.
# R1 retains native-pair reader proofs and scopes source withholding to its round; no bypass callsite or allowlist changes.
# R1 round 2 validates workspace sources at input admission; no bypass callsite or allowlist changes.
# Merging R1 with main accepts the exact three-way module-source merge of session_model_round.py; no bypass scope changed on both sides.
# G2bf r2 unifies destination secrets and handover settings; bypass callsite signatures are unchanged.
# Merging G2bf with main keeps each entry from one side.
# A4bf reuses tenant-scoped approval delivery/redrive; typed projection changes add no bypass call or scope.
# Merging A4bf with main accepts the exact three-way module-source merge of web_chat_runtime.py; no bypass scope changed on both sides.
# D2 excludes member-owned question updates from the terminal execution frontier; all bypass callsites and authority scopes are unchanged.
# D2 round 2 retains native answer exclusions and rechecks answers under the run lock;
# only the two reviewed modules and terminal-frontier query digest change, with no new bypass callsite.
# Merging D2 with main accepts the exact three-way module-source merge of session_human_input.py; no bypass scope changed on both sides.
# D1: limited private-creation Undo in the existing lifecycle; bypass calls and queries are unchanged.
# Merging D1 with main keeps each reviewed entry from one side; no entry changed on both sides.
# Merging D1 with main keeps each entry from one side; no bypass scope changed on both sides.
# R4b bounds stale trigger terminal-boundary discovery; worker query shapes change, bypass grants are unchanged.
# Merging R4b into the landing branch keeps each entry from one side; no bypass scope changed on both sides.
# Merging T-browser with main preserves all reviewed entries; no entry changed on both sides.
# Merging T-browser into the landing branch accepts the exact three-way module-source merge of
# content_input_receipts.py and session_model_round.py; no bypass scope changed on both sides.
# Committed-final recovery retains the owning claim; bypass grants and query shapes are unchanged.
# Artifact selection releases the task lock before materialization; bypass grants and scopes are unchanged.
# Merging R4a into the landing branch accepts the exact three-way module-source merge of
# content_input_receipts.py and web_chat_runtime.py; no bypass scope changed on both sides.
# Merging A4sf into the landing branch accepts the exact three-way module-source merge of
# content_input_receipts.py; no bypass scope changed on both sides.
# Direct trigger delivery and scoped MCP checks retain the existing bypass grants.
# Merging the landing fix with A4sf keeps each entry from one side; no bypass scope changed on both sides.
# Lfix5 aligns R5c's event/tenant/session projection grant with the merged source.
# Against 651cfffb, all 785 scope entries and 122 callsites are unchanged.
# Native source preflight reuses completed validations and transaction identities (R5a);
# private-session recovery shares one session-source predicate (R5j). Against 3940d31c
# (a947a47d, 785 entries) the merged tree has 790 entries: only <module-source> and
# function entries of agent_identity_lifecycle, content_input_receipts,
# machine_runtime_authority, shared_group_authority and workspace_resource_authority
# changed (16 removed / 21 added); the 122 callsites are identical. No new bypass
# scope, authorization, or callsite.
# D9s round 2 completes requester propagation and narrows credential egress.
# Only module-source entries change; existing bypass scopes and callsites remain unchanged.
# Artifact publication reuses only an exactly tenant-pinned source transaction;
# privileged callers use a separate tenant-scoped source session. The existing
# bypass callsites and query shapes are unchanged; only the publication source
# and its containing module have new reviewed digests.
# Bounded tool evidence: 15 changed entries in eight modules, with the same 122 callsites.
# Bridge updates bind event and tenant; legacy backfill counts bind tenant, agent and session.
# Lfix8 changes only runtime_control_bus's module source: its combined bridge/projection
# UPDATE binds the locked event and tenant, while bypass enumeration still returns only tenant/session/event locators.
# Land12 (R7a) adds 23 module-source lines for tool-result group ordering and retry_safe;
# no entry removed, no bypass scope, predicate or callsite changed (still 122 callsites).
# Native directory recovery uses only approved invocation captures; the 122
# bypass callsites and the reviewed entry count (790) remain unchanged.
# Land13 (R7b, R7c, R7e, R8b) versus land12: 27 module-source lines added and 5 removed
# (tenant-pinned InvocationSpan select for approved directory captures, the single
# validation read scope, recovery-seal declared paths); still 122 callsites, no scope change.
# Land14 (R8a, R8c, R9a, R9b) versus land13: 35 module-source lines added and 6 removed
# (dead-letter rejection and pending/processing hold in session dispatch, terminal cancel
# bookkeeping guard and session-scoped late Stop, frontier exclusion of cancel-signal
# recovery_action rows, withholding-notice origin); still 122 callsites, no scope change.
# Land14 fixes: the withholding-notice origin attaches only to internal LLMMessage rows
# (one condition and one comment line in session_model_round); still 122 callsites.
# R11a: only web_chat_runtime's module-source entry changes (stop ends old plan
# clarification); all 790 entries and 122 bypass callsites remain unchanged.
# R10a validates workspace sources at read time and reuses exact no-body refusal proofs.
# Three source/function entries change; all 122 bypass callsites and grants remain identical.
# R10b unifies workspace input readers and preserves bound colleague returns.
# Two module sources and the directory UUID comparison change; 790 entries and 122 callsites remain.
# Land15 (A2a, A2b, R10a, R10b, R11a-R11g) versus land14: module-source and function entries
# change (authority-aware batched preflight in group_source_read, UUID task-session comparison,
# native read-denial receipts); still 122 callsites, no new bypass scope.
# Land16 (R12a, R12b) versus land15: module-source entries of content_input_receipts.py
# (memo key without the ancestor set, visiting/revisiting) and heartbeat.py (one run
# deadline, run_bounded removed); still 122 callsites, no new bypass scope.
# Land16 fix: content_input_receipts.py discards (not removes) the visiting key after
# a scope closes mid-validation; module source only, still 122 callsites.
# Land17 (R13a-R13e, A2d) versus land16: 790 -> 794 entries. A2d: runtime reader and
# employee read merged into one live statement (user narrowed by an explicit tenant
# predicate); ACL body extracted unchanged into _agent_access_for_loaded; 4 consumer
# entries added in permissions. R13b: enqueue_completion_notification reads the root
# task's budget_run_id under an explicit tenant predicate. R13c/R13d: module sources of
# session_tool_runtime, session_permission_runtime, session_model_round and
# web_chat_runtime. Still 122 callsites, no new bypass scope.
# Land19 (R15a, R15g) versus land17: still 794 entries. R15g: the completion-outbox sweep
# settles routes that can never deliver through the existing settle helper (bodies of
# reconcile_terminal_tasks_once x2, _resolve_completion_route,
# produce_terminal_task_completion_notification and the module source of
# runtime_notification_outbox). R15a: module source of session_model_round. Still 122
# callsites, no new bypass scope.
# Land20 (R15b, P1s) versus land19: still 794 entries. R15b: both settlement lock helpers
# also lock the delegation child session (sorted, before the task row), settlement emits
# the colleague's run item (lock_runtime_task_with_session_authority,
# lock_runtime_task_batch_with_session_authority, settle_and_enqueue_runtime_task_terminal,
# module source of runtime_terminal_settlement); the terminal boundary processor ignores
# those display items (_latest_run_event and its module source). P1s is frontend only.
# Still 122 callsites, no new bypass scope.
# Land21 (R15h, R15i, R16a) versus land20: still 794 entries. R15h: the T0 transcript
# sweep reads only the index pointer when idle and recovers finished owners
# (sweep_pending_transcript_t0_bridges and the module source of runtime_control_bus).
# R15i: the session summary runs as a detached task after delivery (module source of
# web_terminal_boundary_processor). R16a is frontend only. Still 122 callsites, no new
# bypass scope.
# Land22 (R17a, R17b, R17c) versus land21: still 794 entries. R17b takes the session
# advisory before row locks on the result-resume path (project_reply in remote_a2a_chat,
# _record in remote_a2a_tasks, commit_sealed_model_round and recover_sealed_model_rounds_once
# in session_model_round, and their module sources; prepare_model_request reuses that
# advisory for its prepared event); R17a changes the module source of web_chat_runtime.
# R17c touches no bypass-reachable function. Still 122 callsites, no new bypass scope.
# Land23 (A2m, A2r-2, G4a) versus land22: still 794 entries, 21 changed hashes. A2r-2
# batches source-graph reads (content_input_receipts, agent_directory_sources, permissions
# with the new agent_access_from_facts, policy, resource_authority,
# workspace_resource_authority, a2a_collaboration_policy, whose two unused roster
# functions and list_active_collaboration_groups_for_agent leave the reachable set);
# A2m removes memory preselection (module source of remote_a2a_chat); G4a moves registry
# discovery onto the public MCP client (resource_discovery). Still 122 callsites, no new
# bypass scope.
# Land24 (R18a, G4b, X1, A2p, R19b, R19a, A2m-f) versus land23: still 794 entries, 12
# changed hashes. A2p cuts member-request statements (database, assistant_binding,
# personal_knowledge_service, session_v2_persistence x2); R19b changes refused-result
# reads (chat_artifact_delivery x2, content_input_receipts); R19a delivers a finished
# colleague result once (direct_invocation_terminal_boundary_processor,
# runtime_notification_outbox, runtime_task_claim_service); R18a settles an effect-free
# unknown delivery as failed (session_model_round). G4b, X1 and A2m-f touch no
# bypass-reachable function. Still 122 callsites, no new bypass scope.
# Land25 (X3) versus land24: still 794 entries, 3 changed hashes. X3 stores tool_name in
# the native V2 result payload (complete_tool_invocation and the module source of
# session_tool_runtime) and projects in-process tool results for members (module source
# of web_chat_runtime). Still 122 callsites, no new bypass scope.
# Land26 (R20a + R20b + G4c) versus land25: still 794 entries, 3 changed hashes, all in
# skill_seeder (R20a isolates each agent in push_default_skills_to_existing_agents and
# counts failures; module source). Still 122 callsites, no new bypass scope.
# Land27 (R21a + X3b + r19iso) versus land26: still 794 entries, 1 changed hash, the
# module source of direct_invocation_terminal_boundary_processor (X3b rebuilds a
# pre-start delegation stop from the stored conversation messages, so the existing
# instruction gate holds; no authorization added). Still 122 callsites, no new bypass scope.
# Land28 (X2) versus land27: still 794 entries, 1 changed hash, the module source of
# web_chat_runtime (broadcast_web_chat_event delivers committed compatibility envelopes
# untouched; no bypass scope or authorization touched). Still 122 callsites.
# Land29 (X3c, X3d, R22a) versus land28: 795 entries, one new and two changed, all in
# session_tool_runtime. X3c adds _member_target_for_invocation, reached from
# complete_tool_invocation: it derives the member-safe file name, fetch host or company
# MCP app label once from the typed arguments, reading Tool (this tenant's row before the
# global row) and MCPServer joined through MCPServerTool, both filtered to this tenant
# and to company-owned servers (owner_user_id IS NULL); no result text, no secrets.
# complete_tool_invocation and the module source change with it. X3d is frontend only;
# R22a changes runtime_result_sources, which no bypass scope reaches. Still 122
# callsites, no new bypass scope.
# Land30 (B8, F1, T1, T3, R24a, R23a/R23b, A2q, A2u, BF) versus land29: 797 entries,
# 123 callsites. One new scope: A2q's runtime_task_worker._has_due_runtime_work runs a
# single read-only SELECT of labelled EXISTS probes (one per worker lane) so an idle
# worker skips draining empty lanes; it returns booleans only and writes nothing. The
# other changed hashes are module sources and bodies edited without new bypass writes:
# A2q's idle-probe split in the four outbox claim_batch/reconcile functions and
# session_control_input; A2u's batched member-round reads in resource_authority,
# workspace_resource_authority and session_model_round; R23a/R23b's stop-during-
# preparation changes in session_model_round and web_chat_runtime; BF's per-row
# savepoints in runtime_budget_service (row errors isolated, database errors fail the
# tick).
# Land31 (R23c, Q2b, X5a, R23d, R25a, X6a, X5b, R23e, X6b) versus land30: still 797
# entries and 123 callsites, no new bypass scope. Changed hashes are module sources and
# bodies edited without new bypass writes: X6a's complete_tool_invocation display
# metadata and session_tool_runtime source; X5a's append_session_events and
# session_v2_persistence source; R23d's session_model_round source; R23c, X5a and X6b's
# web_chat_runtime source (stop-intent ancestry read, delegation signals, member
# permission projection at broadcast).
# Land32 versus land31: still 797 entries and 123 callsites, no new bypass scope. Only
# tenants.py changed: G1b's delete_tenant blocking filter excludes system HR
# (agent_class internal_system) and its comment; no new bypass write.
# Land33 versus land32: 805 entries and 123 callsites, no new bypass scope. A2w's batched
# source checkpoints are reached statically only from expire_session_permission_requests_once
# (runtime_task_worker.py); at runtime outcome approval_required and the missing
# agent_directory_sources key close the artifact and directory paths, and the ContextVar is
# unset there. New keys: _directory_scope_facts, _runtime_request_facts, checkpoint_query,
# checkpoint_rows, checkpoint_values, machine_source_tasks, transcript_event_row and the
# source_read_queries module; the statements of _directory_scope_facts, _runtime_request_facts
# and machine_source_tasks filter by tenant themselves (A2w round 7b).
# Every consumer compares tenant_id before use. No new bypass write.
# Land36 (A2x, A2y, R27) versus land33: still 805 entries and 123 callsites, no new or
# removed key, no new bypass scope, 11 changed hashes, all bodies edited without new
# bypass writes. A2x: session_permission_runtime (module, _source_result reads only the
# columns its checks use), session_tool_runtime (module, _result_for_invocation,
# complete_tool_invocation reuses the source_result already loaded) and
# session_control_input (module, accepted_sequence passed through instead of read
# again). A2y: policy.check_permission classifies optional _permissions rows that the
# caller read at the same checkpoint (no statement of its own), permissions.
# _agent_access_for_loaded passes them and raises 403 when the canonical check fails, and
# the content_input_receipts module batches the published-receipt source check in the
# existing A2w frame. R27 changes no fingerprinted entry.
# Land38 (X7h, R29a, A2z, R28a) versus land36: still 805 entries and 123 callsites, no
# new or removed key, no new bypass scope, 7 changed hashes, all tenant-filtered reads
# without new bypass writes. R29a: runtime_notification_outbox (module, the root
# continuation denial moves into a helper that also reads cancel_state) and
# web_chat_runtime (module, a member stop also cancels a2a_continuation children).
# A2z: session_input_dispatch (module, positive status keys), session_model_round
# (module), session_round_obligation (module, current_run_fences locks and reads only
# the fence columns) and session_tool_runtime (module, prepare_tool_invocation loads
# only the columns it uses). X7h and R28a change no fingerprinted entry.
# Land39 (SP1, SP2b) versus land38: still 805 entries and 123 callsites, no new or
# removed key, no new bypass scope, 1 changed hash: app/database.py (module; SP2b adds
# jit=off to the asyncpg startup settings). SP1 changes no fingerprinted entry.
# Land40 (X8, SP2c) versus land39: 807 entries (+2 new functions, no removed key) and
# still 123 callsites, no new bypass scope. New: web_chat_runtime
# find_stoppable_web_chat_handoff and session_control_input _cancel_target_is_active
# (a completed parent with an outstanding colleague counts as stoppable). Changed:
# web_chat_runtime (module), session_control_input (module,
# settle_pending_controls_for_run, recover_stale_cancel_control_inputs_once).
# SP2c changes no fingerprinted entry.
# Land41 (SP3b) versus land40: still 807 entries and 123 callsites, no new or
# removed key, no new bypass scope. Changed: module source of web_chat_runtime
# (timing decorator and terminal marks) and session_model_round (timing span).
# Land44 (RL1) versus land42/43: 808 entries (one new key) and still 123
# callsites, no new bypass scope. New key: resource_authority
# is_private_resource_owner, a read-only ownership predicate over the
# existing _root_session_owned_by_user. Changed hashes: module source of
# resource_authority, workspace_resource_authority, content_input_receipts,
# chat_artifact_delivery, session_model_round, session_tool_runtime,
# session_permission_runtime; authorize_resource_action,
# authorize_workspace_path, _canonical_root_session,
# create_chat_artifacts_for_message, complete_tool_invocation.
# Land44 (SP4a) versus land44 RL1: 808 entries and 123 callsites unchanged;
# only the module source hash of session_model_round changes (private rounds
# withhold and order without replaying sources). No new key or bypass scope.
# Land45 (SP5a + HB1) versus land44: 123 callsites unchanged, 809 entries.
# SP5a changes only the database.py module source hash. HB1 changes heartbeat.py:
# _heartbeat_tick now calls _load_heartbeat_failure_streaks, one read of
# runtime_tasks inside the existing heartbeat tick bypass (heartbeat.py:1541).
# No new bypass scope or write.
# Land46 (A2fp1) versus land45: 123 callsites and 809 entries unchanged; no key
# added or removed. Changed hashes only: module sources of chat_transcript,
# credential_boundary_loader, runtime_task_worker, session_human_input,
# session_input_dispatch, session_model_round and web_chat_runtime, and the
# functions lock_transcript_session, mark_bound_inputs_applied and
# commit_sealed_model_round. No new bypass scope or write.
# Land47 (A2fp2) versus land46: 123 callsites and 809 entries unchanged; no key
# added or removed. Changed hashes only: module sources of
# workspace_resource_authority and credential_boundary_loader, and the function
# load_exact_secret_boundary (assigned MCP secrets in one statement under the
# same tenant session). No new bypass scope or write.
# Land48 (A2fp3) versus land47: 123 callsites unchanged; 810 entries (+1).
# Added: database._apply_rls_pin (the pin helper now shared by
# pin_rls_tenant_context and enter_rls_bypass; it skips the SET only when
# after_begin already applied the same value in this transaction) and
# RuntimeBudgetService._existing_events (the budget's two event reads in one
# statement under the same bypass session). No longer reachable from a bypass
# scope: session_input_admission.current_input_admission (_locked_admission
# now reads admission, input and command in one locked query, with the same
# tenant and session filters, instead of calling it). The other changed hashes are
# module sources and functions of the same files. No new bypass scope or write.
# Land49 (A2fp4) versus land48: 123 callsites and 810 entries unchanged. The only
# changed hash is the app/database.py module source (pool_pre_ping=False,
# pool_recycle=300 in _engine_pool_kwargs). No new bypass scope or write.
# Land54 (A2fp12 + PX1) versus land53: 123 callsites and 810 entries unchanged.
# The only changed hash is the app/services/content_input_receipts.py module
# source (PX1: shared execution inputs recheck each file after a post-walk
# denial; the path-attribution fields are removed). No new bypass scope or write.
# Land57 (MF1) versus land56: 123 callsites and 810 entries unchanged. The only
# changed hash is the app/services/content_input_receipts.py module source (MF1:
# one frame field for the per-walk bundled Skill hash memo, cleared when the walk
# ends). No new bypass scope or write.
# Land58 (PL1) versus land57: 123 callsites and 810 entries unchanged. The only
# changed hash is the app/database.py module source (pool_use_lifo=True in
# _engine_pool_kwargs). No new bypass scope or write.
# Land59 (F3) versus land58: 123 callsites unchanged; 816 entries (+6). Added:
# credential_boundary_loader._read_inventory_rows and
# load_requester_exact_secret_boundary (the credential inventory in one UNION ALL
# statement under the same tenant session, each source loading the same columns
# as select(Model)), and RuntimeBudgetService._resolve_policy, _create_run and
# create_run_from_policy (twice; policy and budget root in one bypass session).
# The other changed hashes are module sources and functions of the same files
# and web_chat_runtime.py. No new bypass scope or write.
# Land61 (BG1) versus land60: 123 callsites and 816 entries unchanged. The only
# changed hashes are the app/services/heartbeat.py module source (a wait before
# each maintenance step; the long tenant session split into shorter ones) and the
# app/services/web_chat_runtime.py module source (the interactive turn scope
# around execute_web_chat_run). No new bypass scope or write.
# Land62 (RH1) versus land61: 123 callsites unchanged; 815 entries (-1). No longer
# an entry: content_input_receipts._model_request_digest (it no longer takes the
# session; it returns the stored hash of a sealed projected row or hashes the
# loaded snapshot, with no database call). The other changed hashes are module
# sources and functions of content_input_receipts.py and source_read_queries.py
# (projected model request reads). No new bypass scope or write.
# UI v3 (p1-ui-v3) versus land64: 124 callsites (+1); 819 entries (+4). Added:
# app/ops/runtime_retention.py (module source, and run_retention twice: the one
# operator retention command opens one bypass session, reason "operator runtime
# retention", to delete published session_event_outbox copies past the cutoff;
# dry-run by default) and PersonalKnowledgeService._record_unsupported_import (the
# worker's unsupported-type record, now also written when the file is received).
# The other changed hashes are module sources and functions of admin.py,
# tenants.py (join_company), personal_knowledge_service.py (ingest_source_bytes),
# session_permission_runtime.py and session_tool_runtime.py
# (complete_tool_invocation). No other new bypass scope or write.
# UI v3 storage reclaim (p1-v3-store) on top: 124 callsites and 819 entries
# unchanged. The only changed hashes are the module sources of
# app/scripts/storage_lifecycle.py and app/services/workspace_resource_authority.py
# (a missing T0 source.md renders from events.jsonl). No new bypass scope or write.
# UI v3 wave 3 (p1-v3w3) on top: 124 callsites and 819 entries unchanged. The only
# changed hashes are the module sources of app/api/admin.py (the rules count keeps a
# tool row past its deadline), app/services/session_approval.py (the projection keeps
# reason_code and expires_at) and app/services/local_agent_channel_service.py (the
# paired-computer row stores reason_code). No new bypass scope or write.
# UI v3 wave 4 (p1-v3w4) on top: 124 callsites and 819 entries unchanged. The only
# changed hashes are the module source of app/api/admin.py (the rules count reads the
# shared approval_waiting_conditions) and the module source and complete_tool_invocation
# of app/services/session_tool_runtime.py (a denied result keeps the decision's reason
# codes; update/reconcile memory writes carry `remembered`). No new bypass scope or write.
# Version-two wave (p1-land74) on top: 124 callsites and 819 entries unchanged. The only
# changed hashes are the module sources of app/services/session_input_dispatch.py (a
# message sent while the assistant is busy waits for its own turn),
# app/services/user_offboarding_service.py (a leaver's files in a transferred bot move to
# the successor, tenant-scoped updates), app/services/workspace_resource_authority.py (a
# new file on a deleted file's path is its writer's), app/services/web_chat_runtime.py (a
# turn does not inherit another turn's permission inputs), and the module source and
# produce_terminal_task_completion_notification of
# app/services/runtime_notification_outbox.py (the summary goes through
# published_result_summary). No new bypass scope or write.
# fold1 (p1-land78) on top: 823 entries unchanged in count. The only changed hashes are
# the module sources of app/services/session_input_dispatch.py (an `auto` message that
# loses the start re-resolves and joins the running turn), app/services/session_human_input.py
# (a terminal steer re-targets to another active chat run of the same session, read-only
# ghost check) and app/services/session_v2_persistence.py (`requested_kind` joins the
# accepted target keys). No new bypass scope, callsite or write.
# slim1 (p1-land79) on top: 823 entries unchanged in count. The only changed hashes are
# the module sources of app/services/content_input_receipts.py (the model_digests cache
# and _immutable_model_digest are gone) and app/services/source_read_queries.py (the
# catalogue's models CTE selects input_bindings for sealed rows), and the module source
# and _validate_response_payload of
# app/services/direct_invocation_terminal_boundary_processor.py (the request-hash check
# uses _model_request_digest). No new bypass scope, callsite or write.
# gap1 (p1-land80) on top: 819 digest entries unchanged in count. The only changed hashes
# are the module source and append_session_events of app/services/session_v2_persistence.py
# (one after-commit transcript_t0_bridge wake per call, same pieces as the V1 writer) and the
# module source of app/services/web_terminal_boundary_processor.py (one timing log line per
# delivered boundary, ids and milliseconds only). No new bypass scope, callsite or write.
RLS_BYPASS_SCOPES_SHA256 = "27b1b31568746ab161975328f9db561fc8e0fcda8dd759579097edb82f1c3279"


def scan_rls_bypass_callsites(app_root: Path) -> list[RLSBypassCallsite]:
    analyzer = _RLSBypassAnalyzer(app_root)
    callsites: list[RLSBypassCallsite] = []
    for module, node in analyzer.direct_calls:
        context = analyzer._context_item(module, node)
        if context is None:  # already enforced by the analyzer
            raise analyzer._error(module, node, "RLS bypass callsite has no scope")
        bypass_scope, _ = context
        enclosing = analyzer._enclosing_function(module, node)

        reason = next(
            (ast.unparse(keyword.value) for keyword in node.keywords if keyword.arg == "reason"),
            "",
        )
        query_fields: list[str] = []
        for nested in ast.walk(bypass_scope):
            if not isinstance(nested, ast.Call):
                continue
            operation = _call_name(nested)
            if operation not in {"select", "insert", "update", "delete"}:
                continue
            arguments = ",".join(ast.unparse(argument) for argument in nested.args)
            query_fields.append(f"{operation}:{arguments}")
        if not query_fields:
            query_fields.append("session-state-only")

        callsites.append(
            RLSBypassCallsite(
                file=module.path.relative_to(app_root.parent).as_posix(),
                function=enclosing.node.name if enclosing else "<module>",
                reason_expression=reason,
                allowed_query_fields=tuple(dict.fromkeys(query_fields)),
            )
        )
    return callsites


def _grant(
    file: str,
    function: str,
    reason_expression: str,
    allowed_query_fields: tuple[str, ...],
) -> RLSBypassGrant:
    return RLSBypassGrant(
        file=file,
        function=function,
        reason_expression=reason_expression,
        allowed_query_fields=allowed_query_fields,
        owner="platform-security",
        # Renewed 2026-12-03 after re-review: since the 2026-11-01 renewal only four
        # grants were added (runtime_retention, the Telegram webhook operator script,
        # OIDC account uniqueness, worker due-work discovery), each reviewed at land.
        expires_on=date(2026, 12, 31),
    )


RLS_BYPASS_ALLOWLIST = (
    _grant(
        # OIDC global account uniqueness (main 64c01175, slice S2, reviewed
        # three times): subject + case-insensitive email conflict check must
        # see rows hidden by the tenant pin. Read-only, one User.id probe.
        "app/services/oidc_service.py",
        "login_or_register",
        "'OIDC account uniqueness check'",
        ("select:User.id",),
    ),
    _grant(
        "app/services/runtime_user_identity.py",
        "load_runtime_user",
        "'runtime exact user recovery lookup'",
        ("select:User,Tenant.is_active",),
    ),
    _grant(
        "app/api/desktop_auth.py",
        "exchange_refresh_token",
        "'desktop global refresh exchange'",
        ("session-state-only",),
    ),
    _grant(
        "app/api/desktop_auth.py",
        "feishu_callback_desktop",
        "'desktop global feishu sign-in'",
        ("update:RefreshToken",),
    ),
    _grant(
        "app/services/assistant_binding.py",
        "_classify_hidden",
        "'classify assistant binding that is not visible in the selected company'",
        ("select:Agent.deleted_at,Agent.tenant_id",),
    ),
    _grant(
        "app/services/business_teams.py",
        "_live_user",
        "'reload platform administrator before business team action'",
        ("session-state-only",),
    ),
    _grant(
        "app/services/identity_dry_run.py",
        "_foreign_blocks",
        "'identity_dry_run_global_unique_exists'",
        ("session-state-only",),
    ),
    _grant(
        "app/services/identity_links.py",
        "_bindings_for_providers",
        "'identity link subject binding check'",
        (
            "select:ExternalIdentity.id,ExternalIdentity.provider_id,ExternalIdentity.user_id,"
            "ExternalIdentity.provider_user_id,ExternalIdentity.provider_open_id,ExternalIdentity.provider_union_id",
        ),
    ),
    _grant(
        "app/services/identity_links.py",
        "_hidden_provider",
        "'identity link provider tenant check'",
        ("select:IdentityProvider.id,IdentityProvider.tenant_id,IdentityProvider.is_active",),
    ),
    _grant(
        "app/services/identity_links.py",
        "_hidden_user",
        "'identity link account tenant check'",
        ("select:User.id,User.tenant_id,User.is_active",),
    ),
    _grant(
        "app/services/identity_links.py",
        "_reject_missing_member",
        "'identity link directory tenant check'",
        ("select:OrgMember.tenant_id",),
    ),
    _grant(*("app/api/admin.py", "_load_platform_admin_agent_and_pin", "reason", ("select:Agent",))),
    _grant(
        *(
            "app/api/admin.py",
            "list_companies",
            "'platform admin company list and cross-tenant stats'",
            (
                "select:sqla_func.coalesce(sqla_func.sum(Agent.tokens_used_total), 0)",
                "select:Tenant",
                "select:sqla_func.count()",
                "select:User.email",
            ),
        )
    ),
    _grant(
        *(
            "app/api/admin.py",
            "toggle_company",
            "'platform admin company status transition'",
            ("select:Tenant",),
        )
    ),
    _grant(
        "app/ops/runtime_retention.py",
        "run_retention",
        "'operator runtime retention'",
        ("delete:SessionEventOutbox",),
    ),
    _grant(
        *(
            "app/scripts/audit_tenant_null_semantics.py",
            "audit_tenant_null_semantics",
            "'tenant NULL semantics read-only audit'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/scripts/repair_knowledge_provenance.py",
            "_main",
            "'append-only cross-tenant Knowledge provenance repair'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/scripts/storage_lifecycle.py",
            "_authoritative_agent_tenants",
            "'storage lifecycle fleet Agent tenant authority inventory'",
            ("select:Agent.id,Agent.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/api/admin.py",
            "get_metrics_timeseries",
            "'platform admin metrics timeseries cross-tenant aggregation'",
            (
                "select:sqla_func.coalesce(sqla_func.sum(TokenUsageEvent.tokens), 0)",
                "select:sqla_func.date(Tenant.created_at).label('d'),sqla_func.count().label('cnt')",
                "select:sqla_func.date(User.created_at).label('d'),sqla_func.count().label('cnt')",
                "select:sqla_func.date(TokenUsageEvent.created_at).label('d'),sqla_func.coalesce(sqla_func.sum(TokenUsageEvent.tokens), 0).label('tokens')",
                "select:sqla_func.count()",
            ),
        )
    ),
    _grant(
        *(
            "app/api/admin.py",
            "get_metrics_leaderboards",
            "'platform admin metrics leaderboard cross-tenant aggregation'",
            (
                "select:Agent.name,Tenant.name.label('company'),agent_tokens.label('tokens')",
                "select:Tenant.name,sqla_func.coalesce(sqla_func.sum(Agent.tokens_used_total), 0).label('tokens')",
            ),
        )
    ),
    _grant(
        *(
            "app/api/auth.py",
            "get_registration_config",
            "'public registration bootstrap status'",
            ("select:func.count()",),
        )
    ),
    _grant(
        *(
            "app/api/auth.py",
            "register",
            "'public registration uniqueness and bootstrap checks'",
            ("select:func.count()", "select:User", "select:Tenant"),
        )
    ),
    _grant(
        *(
            "app/services/feishu_app_registration.py",
            "_persist_registered_credentials",
            "f'Feishu registration actor revalidation for {context.session_id}'",
            ("select:User",),
        )
    ),
    _grant(
        *(
            "app/services/startup_bootstrap.py",
            "ensure_default_tenant",
            "'startup default tenant bootstrap'",
            ("insert:Tenant",),
        )
    ),
    _grant(*("app/api/auth.py", "login", "'public login identifier lookup'", ("select:User", "select:Tenant"))),
    _grant(
        *(
            "app/api/channel_rls.py",
            "load_public_agent_channel_config",
            "f'public {channel_type} webhook channel lookup for agent {agent_id}'",
            ("select:ChannelConfig", "select:Agent.tenant_id", "select:Tenant.is_active"),
        )
    ),
    _grant(
        *(
            "app/api/feishu.py",
            "_load_public_sso_scan_session",
            "f'public feishu sso session lookup for {session_id}'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/api/feishu.py",
            "feishu_card_callback",
            "f'public feishu card approval lookup for {approval_uuid}'",
            ("select:ApprovalRequest", "select:AgentModel"),
        )
    ),
    _grant(*("app/api/tenants.py", "self_create_company", "'self-service company creation'", ("select:User",))),
    _grant(
        *(
            "app/api/tenants.py",
            "join_company",
            "'tenant join invitation lookup'",
            ("select:InvitationCode", "select:Tenant", "select:User"),
        )
    ),
    _grant(*("app/api/tenants.py", "list_tenants", "'platform-admin list tenants'", ("select:Tenant",))),
    _grant(
        *(
            "app/api/tenants.py",
            "_assign_user_to_tenant",
            "'platform-admin assign user to tenant'",
            ("select:Tenant", "select:User"),
        )
    ),
    _grant(*("app/api/tenants.py", "_platform_admin_bypass_scope", "reason", ("session-state-only",))),
    _grant(
        *(
            "app/api/webhooks.py",
            "receive_webhook",
            "'public webhook token resolution (tenant unknown until trigger found)'",
            ("select:AgentTrigger",),
        )
    ),
    _grant(
        *(
            "app/core/permissions.py",
            "_load_agent_for_user",
            "f'platform-admin agent access lookup for {agent_id}'",
            ("select:Agent",),
        )
    ),
    _grant(
        *(
            "app/core/permissions.py",
            "require_agent_owner_or_admin",
            "f'platform-admin agent ownership lookup for {agent_id}'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/core/security.py",
            "verify_refresh_token",
            "'refresh token lookup'",
            ("select:RefreshToken", "select:User.tenant_id"),
        )
    ),
    _grant(
        *(
            "app/core/security.py",
            "revoke_refresh_token",
            "'refresh token revoke lookup'",
            ("select:RefreshToken", "select:User.tenant_id"),
        )
    ),
    _grant(
        *(
            "app/core/security.py",
            "authenticate_request_user",
            "'platform-admin identity lookup before selected-tenant override'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/core/security.py",
            "authenticate_request_user",
            "'tenantless authenticated identity lookup before company bootstrap'",
            ("session-state-only",),
        )
    ),
    _grant(
        "app/scripts/reregister_telegram_webhooks.py",
        "run",
        "'Operator Telegram webhook secret migration'",
        ("select:*columns",),
    ),
    _grant(
        *(
            "app/scripts/backfill_mcp_tool_names.py",
            "_run",
            "'Step 6 MCP canonical name backfill'",
            ("select:Tool", "update:Tool"),
        )
    ),
    _grant(
        *(
            "app/scripts/cleanup_duplicate_feishu_users.py",
            "main",
            "'feishu identity maintenance: backfill+merge users across all tenants'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/scripts/migrate_schedules_to_triggers.py",
            "migrate",
            "'one-time schedule→trigger migration across all agents'",
            (
                "select:AgentSchedule.id,AgentSchedule.agent_id,AgentSchedule.name,AgentSchedule.instruction,AgentSchedule.cron_expr,AgentSchedule.is_enabled,AgentSchedule.run_count,AgentSchedule.last_run_at",
                "select:AgentTrigger",
            ),
        )
    ),
    _grant(
        *(
            "app/scripts/repair_false_tool_evidence_notices.py",
            "_main",
            "'audited cross-tenant repair of exact retired tool-evidence verifier notices'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/agent_identity_lifecycle.py",
            "ensure_agent_identity",
            "rls_bypass_reason",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/agent_seeder.py",
            "seed_default_agents",
            "'first-startup default-agent seeding: resolve platform admin + seed Morty/Meeseeks'",
            ("select:SystemSetting", "select:Agent", "select:Skill", "select:Tool", "select:User"),
        )
    ),
    _grant(
        *(
            "app/services/approval_ticket.py",
            "consume_approval_ticket",
            "'approval ticket tenant locator'",
            ("select:ApprovalRequest.tenant_id,ApprovalRequest.agent_id",),
        )
    ),
    _grant(
        *(
            "app/services/approval_ticket.py",
            "reconcile_stuck_approval_tickets",
            "'approval ticket execution reconciliation locator'",
            ("select:ApprovalRequest.id,ApprovalRequest.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/services/business_task_runtime.py",
            "finalize_business_task_execution",
            "'business task finalization locator'",
            ("select:RuntimeTask.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/services/channel_ingress_inbox.py",
            "_worker_session",
            "f'channel_ingress_inbox.{operation}'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/channel_delivery_outbox.py",
            "_worker_session",
            "f'channel_delivery_outbox.{operation}'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/budget_transition_outbox.py",
            "_worker_session",
            "f'budget_transition_outbox.{operation}'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/business_task_runtime.py",
            "mark_business_task_execution_started",
            "'business task runtime locator'",
            ("select:RuntimeTask.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/services/delegation_session_repair.py",
            "_projection_truth",
            "'peer delegation Session repair verification'",
            ("select:RuntimeTask", "select:ChatSession.id", "select:ChatTranscriptEvent.run_id"),
        )
    ),
    _grant(
        *(
            "app/services/delegation_session_repair.py",
            "repair_peer_delegation_session_projections",
            "'peer delegation Session repair scan'",
            ("select:RuntimeTask",),
        )
    ),
    _grant(
        *(
            "app/services/code_execution/probe.py",
            "store_latest_sandbox_probe_evidence",
            "'code execution sandbox probe latest evidence write'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/code_execution/probe.py",
            "latest_sandbox_probe_health",
            "'code execution sandbox probe latest evidence health read'",
            ("select:SystemSetting",),
        )
    ),
    _grant(
        *(
            "app/services/decision_trace.py",
            "_tenant_for_decision",
            "f'decision feedback tenant resolution for {normalized_id}'",
            ("select:DecisionTraceRecord.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/services/dingtalk_stream.py",
            "_configured_channels",
            "'dingtalk start_all — enumerate all configured channels across tenants'",
            ("select:ChannelConfig", "select:TenantChannelConfig"),
        )
    ),
    _grant(
        *(
            "app/services/evolution_daemon.py",
            "_bypass_session",
            "'personal-kb import job drain — recover stale queued/running person-scope jobs'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/evolution_daemon.py",
            "_drain_company_kb_jobs",
            "'company-kb import job drain — recover queued and stale claimed jobs'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/evolution_daemon.py",
            "_heartbeat_loop",
            "'pending-reply expiry sweep — expire stale contexts across all tenants'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/feishu_ws.py",
            "start_all",
            "'feishu start_all — enumerate all configured channels across tenants'",
            ("select:ChannelConfig",),
        )
    ),
    _grant(
        *(
            "app/services/heartbeat.py",
            "_run_chat_artifact_snapshot_retention",
            "'chat artifact snapshot retention across tenants'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/heartbeat.py",
            "_heartbeat_tick",
            "'heartbeat tick — enumerate all running/idle agents across tenants'",
            ("select:Agent",),
        )
    ),
    _grant(
        *(
            "app/services/heartbeat.py",
            "_workspace_full_sweep",
            "'workspace full sweep — enumerate active tenants across all agents'",
            ("select:Agent.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/services/hook_runtime_config.py",
            "apply_all_persisted_hook_runtime_configs",
            "'hook runtime config startup load'",
            ("select:SystemSetting",),
        )
    ),
    _grant(
        *(
            "app/services/local_agent_channel_service.py",
            "resolve_ws_ticket",
            "'local agent channel ws ticket lookup'",
            ("select:LocalAgentChannelWsTicket,LocalAgentBridgeConnection,User,Tenant",),
        )
    ),
    _grant(
        *(
            "app/services/local_agent_channel_service.py",
            "resolve_browser_session_ws_ticket",
            "'local agent browser ws ticket actor lookup'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/local_bridge_service.py",
            "_pairing_identity_is_live",
            "'local bridge pairing live identity check'",
            ("select:User.id",),
        )
    ),
    _grant(
        *(
            "app/services/local_bridge_service.py",
            "_load_pairing_by_user_code",
            "'local bridge user-code pairing lookup'",
            ("select:LocalAgentBridgePairingSession",),
        )
    ),
    _grant(
        *(
            "app/services/local_bridge_service.py",
            "create_pairing_session",
            "'anonymous local bridge pairing init (unbound pending holding scope)'",
            ("insert:LocalAgentBridgePairingSession", "insert:Tenant", "select:LocalAgentBridgePairingSession"),
        )
    ),
    _grant(
        *(
            "app/services/local_bridge_service.py",
            "approve_pairing_session",
            "'local bridge pairing approval tenant rebind'",
            ("update:LocalAgentBridgePairingSession",),
        )
    ),
    _grant(
        *(
            "app/services/local_bridge_service.py",
            "reject_pairing_session",
            "'local bridge pairing reject tenant rebind'",
            ("update:LocalAgentBridgePairingSession",),
        )
    ),
    _grant(
        *(
            "app/services/local_bridge_service.py",
            "_load_pairing_by_device_code",
            "'local bridge device-code pairing lookup'",
            ("select:LocalAgentBridgePairingSession",),
        )
    ),
    _grant(
        *(
            "app/services/local_bridge_service.py",
            "resolve_bridge_auth_context",
            "'local bridge bearer token lookup'",
            ("select:LocalAgentBridgeConnection",),
        )
    ),
    _grant(
        *(
            "app/services/plan_mode_cutover.py",
            "mark_existing_triggers_plan_exempt",
            "'plan-mode cutover grandfather (cross-tenant trigger exemption)'",
            ("select:AgentTrigger",),
        )
    ),
    _grant(
        *(
            "app/services/plugin_hook_service.py",
            "register_installed_plugin_hooks",
            "'plugin hook startup registration'",
            ("select:PluginHookRegistration.tenant_id",),
        )
    ),
    _grant(
        *("app/services/resource_discovery.py", "_load", "'global ModelScope API token config read'", ("select:Tool",))
    ),
    _grant(*("app/services/resource_discovery.py", "_load", "'global Smithery API key config read'", ("select:Tool",))),
    _grant(
        *(
            "app/services/runtime_budget_service.py",
            "_budget_session",
            "f'runtime_budget_service.{operation}'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_notification_outbox.py",
            "_worker_session",
            "f'runtime_notification_outbox.{operation}'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/team_fanout_recovery.py",
            "_worker_session",
            "f'team_fanout_recovery.{operation}'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_control_bus.py",
            "sweep_pending_transcript_t0_bridges",
            "'sweep pending transcript T0 projections'",
            ("select:ChatTranscriptEvent.id,ChatTranscriptEvent.tenant_id,ChatTranscriptEvent.session_id",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_task_service.py",
            "list_active_runtime_task_records",
            "'restart-safe async-delegation resume scan'",
            ("select:RuntimeTask.id,RuntimeTask.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_task_service.py",
            "reconcile_orphaned_runtime_tasks",
            "'startup orphaned runtime-task reconcile'",
            ("select:RuntimeTask.id,RuntimeTask.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/scripts/reconcile_orphaned_trigger_runs.py",
            "_collect_orphans",
            "'reconcile orphaned trigger runtime tasks'",
            ("select:RuntimeTask.id,RuntimeTask.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/services/hr_creation_reconciliation.py",
            "reconcile_hr_creation_drafts_once",
            "'HR draft expiry and orphaned provisioning reconciliation'",
            ("select:HrCreationDraft.id,HrCreationDraft.provisioning_task_id",),
        )
    ),
    _grant(
        *(
            "app/services/business_task_reconciliation.py",
            "reconcile_stale_business_tasks_once",
            "'BusinessTask expired worker lease reconciliation'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_task_worker.py",
            "claim_and_dispatch_once",
            "'runtime task worker claim pending executable tasks'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_task_worker.py",
            "_discover_terminal_boundary_tenants",
            "'runtime task worker discover terminal boundary tenants'",
            ("session-state-only",),
        )
    ),
    _grant(
        # A2q: one read-only result boolean per existing polling consumer.
        # No identifiers, content, mutation or claim authority leave this scope.
        "app/services/runtime_task_worker.py",
        "_has_due_runtime_work",
        "'runtime task worker discover due consumer work'",
        ("select:*(leg.label(lane) for lane, leg in candidates.items())",),
    ),
    _grant(
        *(
            "app/services/runtime_task_worker.py",
            "recover_session_control_inputs_once",
            "'runtime task worker recover stale Session V2 control inputs'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_task_worker.py",
            "expire_session_permission_requests_once",
            "'runtime task worker recover and expire Session V2 permission requests'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_task_worker.py",
            "recover_session_model_rounds_once",
            "'runtime task worker recover sealed Session V2 model rounds'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_task_worker.py",
            "recover_session_terminal_outcomes_once",
            "'runtime task worker recover sealed Session V2 terminal outcomes'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_task_worker.py",
            "recover_session_terminal_outcomes_once",
            "'runtime task worker recover Session V2 terminal candidates'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_task_worker.py",
            "recover_turn_replacement_sagas_once",
            "'runtime task worker recover Session V2 turn replacement sagas'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_task_worker.py",
            "recover_stale_session_input_admissions_once",
            "'runtime task worker recover stale Session V2 input admissions'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_task_worker.py",
            "recover_session_input_dispatches_once",
            "'runtime task worker dispatch admitted Session V2 inputs'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/runtime_task_worker.py",
            "recover_terminal_target_session_inputs_once",
            "'runtime task worker roll over Session V2 steers after target run terminal'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/session_event_outbox.py",
            "_worker_session",
            "f'session_event_outbox.{operation}'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/session_v2_persistence.py",
            "resolve_session_command_authority",
            "'session command platform-admin actor recovery lookup'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/session_workspace_snapshot.py",
            "recover_workspace_restores_from_transcript",
            "'workspace restore crash recovery'",
            ("select:ChatTranscriptEvent.id", "select:AuditLog.id"),
        )
    ),
    _grant(
        *(
            "app/services/audit_logger.py",
            "write_audit_log",
            "'operator system audit log insert'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/audit_logger.py",
            "write_platform_security_audit_event",
            "'operator platform security audit insert'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/platform_security_audit.py",
            "query_platform_security_audit_events",
            "'operator platform security audit query'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/platform_security_audit.py",
            "verify_persisted_platform_security_audit_chain",
            "'operator platform security audit chain verification'",
            ("session-state-only",),
        )
    ),
    _grant(
        *(
            "app/services/skill_seeder.py",
            "seed_skills",
            "'startup builtin skill registry seed'",
            ("select:Skill",),
        )
    ),
    _grant(
        *(
            "app/services/skill_seeder.py",
            "cleanup_retired_builtin_skills",
            "'startup maintenance: remove retired builtin skills across all agent workspaces'",
            ("delete:skill", "select:Agent", "select:Skill"),
        )
    ),
    _grant(
        *(
            "app/services/skill_seeder.py",
            "push_default_skills_to_existing_agents",
            "'startup: push default skills to every existing agent across tenants'",
            ("select:Agent", "select:Skill"),
        )
    ),
    _grant(
        *(
            "app/services/t0_logger.py",
            "backfill_missing_chat_transcript_t0",
            "'startup legacy chat transcript/T0 backfill enumerate'",
            ("select:func.count(ChatTranscriptEvent.id)",),
        )
    ),
    _grant(
        *(
            "app/services/tenant_resolver.py",
            "resolve_tenant_for_agent",
            "f'tenant resolution for agent {agent_uuid}'",
            ("select:Agent.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/services/tenant_resolver.py",
            "resolve_tenant_for_plan",
            "f'tenant resolution for plan {plan_id}'",
            ("select:AgentPlanRequest.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/services/tenant_resolver.py",
            "resolve_tenant_for_runtime_task",
            "f'tenant resolution for runtime task {task_uuid}'",
            ("select:RuntimeTask.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/services/tenant_resolver.py",
            "resolve_tenant_for_user",
            "f'tenant resolution for user {user_uuid}'",
            ("select:User.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/services/tenant_resolver.py",
            "resolve_tenant_for_chat_session",
            "f'tenant resolution for chat session {session_uuid}'",
            ("select:ChatSession.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/services/tenant_resolver.py",
            "resolve_tenant_for_transcript_event",
            "f'tenant resolution for transcript event {event_uuid}'",
            ("select:ChatTranscriptEvent.tenant_id",),
        )
    ),
    _grant(
        *(
            "app/services/tool_seeder.py",
            "seed_builtin_tools",
            "'startup builtin-tool seeding: upsert platform tools + auto-assign to all agents'",
            ("select:Agent.id", "delete:obsolete", "select:Tool"),
        )
    ),
    _grant(
        *(
            "app/services/trigger_daemon.py",
            "_tick",
            "'trigger daemon tick — enumerate all enabled triggers across tenants'",
            ("select:AgentTrigger",),
        )
    ),
    _grant(
        *(
            "app/services/trigger_daemon.py",
            "backfill_null_reply_contexts",
            '"trigger reply_context backfill — enumerate all tenants\' enabled triggers"',
            ("select:AgentTrigger",),
        )
    ),
    _grant(
        *(
            "app/services/wechat_personal_stream.py",
            "start_all",
            "'wechat_personal start_all — enumerate all connected channels across tenants'",
            ("select:ChannelConfig", "select:ExternalPrincipal.id"),
        )
    ),
    _grant(
        *(
            "app/services/wecom_stream.py",
            "start_all",
            "'wecom start_all — enumerate all configured channels across tenants'",
            ("select:ChannelConfig",),
        )
    ),
)
