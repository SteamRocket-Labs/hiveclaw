import { get } from '../core/request';

export interface BusinessTeamCaller {
  id: string;
  display_name: string;
  role: string;
  tenant_id: string | null;
  department_id: string | null;
  department_name: string | null;
  can_create: boolean;
  can_install: boolean;
}

export interface BusinessTeamSummary {
  id: string;
  tenant_id: string;
  name: string;
  status: string;
  department_name: string | null;
  created_by_display_name: string;
  my_role: string | null;
  can_manage: boolean;
  member_count: number;
  active_registered_count: number;
}

export interface BusinessTeamMember {
  id: string;
  role: string;
  status: string;
  registered: boolean;
  authority: boolean;
  display_name: string;
  email: string | null;
  user_id: string | null;
  org_member_id: string | null;
  joined_at: string | null;
  left_at: string | null;
}

export interface BusinessTeamAffiliation {
  agent_id: string;
  agent_name: string;
  owner_display_name: string;
  actions: string[];
  effect: string;
  use_access: string;
  execution: string;
  caller_can_use?: boolean;
  manage_granted: boolean;
  home_team: boolean;
  owner_unchanged: boolean;
}

export interface BusinessTeamDetail extends BusinessTeamSummary {
  members: BusinessTeamMember[];
  affiliations: BusinessTeamAffiliation[];
  home_employees?: Array<{ id: string; name: string }>;
  private_sessions: boolean;
  visible?: boolean;
  access?: string;
  membership_id?: string;
  shared_agent_id?: string;
  removed_agent_id?: string;
}

export interface BusinessTeamList {
  tenant_id: string;
  caller: BusinessTeamCaller;
  teams: BusinessTeamSummary[];
}

export const businessTeamsApi = {
  list: () => get<BusinessTeamList>('/business-teams'),
  read: (teamId: string) => get<BusinessTeamDetail>(`/business-teams/${teamId}`),
};
