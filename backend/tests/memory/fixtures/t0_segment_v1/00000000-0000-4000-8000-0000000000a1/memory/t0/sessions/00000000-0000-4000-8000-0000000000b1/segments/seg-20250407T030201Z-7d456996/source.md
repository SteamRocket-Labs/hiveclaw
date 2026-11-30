# T0 Session Ledger

schema_version: t0.session-ledger.v1
agent_id: 00000000-0000-4000-8000-0000000000a1
session_id: 00000000-0000-4000-8000-0000000000b1
segment_id: seg-20250407T030201Z-7d456996
created_at: 2025-04-07T03:02:01.123456+00:00

<t0_event id="evt_d5ad86e12aa54038996047c362d4d762" seq="1" event_type="user_message" role="user" created_at="2025-04-07T03:02:01.123456+00:00" message_id="000000000000400080000000000000e1" actor_id="000000000000400080000000000000d1" tenant_id="000000000000400080000000000000c1" runtime_task_id="任务一" turn_id="轮次一" intent_id="" source="runtime" sensitivity="PL1_public">
  <content>你好 &lt;朋友&gt; &amp; 同事
请记住："甲" 与 '乙'。</content>
  <metadata>{"runtime_task_id": "任务一", "turn_id": "轮次一", "嵌套": {"备注": ["\"甲\"", "&lt;乙&gt; &amp; 丙"]}}</metadata>
</t0_event>

<t0_event id="evt_dea86e68a43e4f339bd4c35ee7226f5e" seq="2" event_type="assistant_message" role="assistant" created_at="2025-04-07T03:02:06.123456+00:00" message_id="" actor_id="" tenant_id="000000000000400080000000000000c1" runtime_task_id="" turn_id="轮次一" intent_id="" source="runtime" sensitivity="PL1_public">
  <content>已记录。第二行 &amp; &lt;完成&gt;。</content>
  <metadata>{"turn_id": "轮次一", "来源": "测试"}</metadata>
</t0_event>

<t0_event id="evt_a307facdb10a448985fdb8170e12693d" seq="3" event_type="segment_boundary" role="system" created_at="2025-04-07T03:03:01.123456+00:00" message_id="" actor_id="" tenant_id="" runtime_task_id="任务一" turn_id="轮次一" intent_id="" source="t0_ledger" sensitivity="PL1_public">
  <content>complete</content>
  <metadata>{"boundary_event_id": "evt_a307facdb10a448985fdb8170e12693d", "boundary_id": "evt_a307facdb10a448985fdb8170e12693d", "reason": "complete", "runtime_task_id": "任务一", "turn_id": "轮次一"}</metadata>
</t0_event>

