import { post } from '../core';

export interface SharedTeamTask {
  id: string;
  agent_id: string;
  agent_name: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  responsible_user_id: string;
  responsible_name: string | null;
  created_by_name: string | null;
  updated_at: string;
  can_handover: boolean;
  work_context: { type: 'text'; text: string; display_content: string; team_task_source: Record<string, string> } | null;
}
export interface TaskResponsibilityChange {
  request_id: string;
  responsible_user_id: string | null;
  expected_updated_at: string;
  reason: string;
}
export interface TaskSharingChange extends TaskResponsibilityChange { business_team_id: string | null }
export interface TaskChangeReceipt { receipt_id: string; task: SharedTeamTask; paused_routine_count: number }
export const teamTasksApi = {
  share: (agentId: string, taskId: string, body: TaskSharingChange) =>
    post<TaskChangeReceipt>(`/agents/${agentId}/tasks/${taskId}/team-sharing`, body),
};
