from pathlib import Path


def test_pack_policy_and_legacy_mcp_routes_removed_from_packs_module():
    project_root = Path(__file__).resolve().parents[3]
    main_source = (project_root / "backend/app/main.py").read_text()

    # The pack catalog/policy routes (skill+MCP cutover, Part 7) and the legacy
    # Tool-grouped MCP routes (reconciled to api/mcp_servers.py) were removed from
    # api/packs.py first; P3 item 7 then deleted the unmounted module itself, which
    # subsumes every route-level absence check that used to read its source.
    assert not (project_root / "backend/app/api/packs.py").exists()

    # Surviving governance/runtime summary routes moved to the capabilities router;
    # main.py must not mount a legacy packs router at all.
    assert "packs_router" not in main_source


def test_runtime_summary_routes_live_in_capabilities_module():
    project_root = Path(__file__).resolve().parents[3]
    capabilities_source = (project_root / "backend/app/api/capabilities.py").read_text()

    # P3 item 7: capability-summary had no client and is removed; runtime-summary stays.
    assert "capability-summary" not in capabilities_source
    assert '@router.get("/chat/sessions/{session_id}/runtime-summary")' in capabilities_source


def test_canonical_mcp_server_routes_live_in_mcp_servers_module():
    project_root = Path(__file__).resolve().parents[3]
    mcp_source = (project_root / "backend/app/api/mcp_servers.py").read_text()

    # Canonical server-first MCP routes (no /records, stable {server_id} delete).
    assert '@router.get("/enterprise/mcp-servers")' in mcp_source
    assert '@router.post("/enterprise/mcp-servers/import")' in mcp_source
    assert '@router.delete("/enterprise/mcp-servers/{server_id}")' in mcp_source
    # The pack-derived /records path is gone.
    assert "/enterprise/mcp-servers/records" not in mcp_source
