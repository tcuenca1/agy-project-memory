export type MemoryKind = 'decision' | 'note' | 'convention' | 'gotcha' | 'milestone';
export type MemoryStatus = 'active' | 'superseded' | 'archived';
export type TaskStatus = 'todo' | 'in_progress' | 'blocked' | 'done';
export type TaskPriority = 'low' | 'medium' | 'high';

export interface WorkspaceRecord {
  id: string;
  path: string;
  name: string;
  summary: string;
  currentFocus: string;
  techStack: string[];
  additionalPaths?: string[];
  createdAt: string;
  updatedAt: string;
  lastAccessedAt: string;
}

export interface MemoryRecord {
  id: string;
  workspaceId: string;
  kind: MemoryKind;
  title: string;
  content: string;
  rationale: string;
  tags: string[];
  status: MemoryStatus;
  supersededBy: string | null;
  pinned: boolean;
  sourceConversationId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskRecord {
  id: string;
  workspaceId: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  ownerConversationId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SessionHandoffRecord {
  id: string;
  workspaceId: string;
  conversationId: string | null;
  title: string;
  summary: string;
  filesTouched: string[];
  nextSteps: string[];
  createdAt: string;
}

export interface SearchHit {
  source: 'memory' | 'handoff';
  id: string;
  workspaceId: string;
  kind: MemoryKind | 'handoff';
  title: string;
  snippet: string;
  content: string;
  rationale?: string;
  tags?: string[];
  pinned?: boolean;
  status?: MemoryStatus;
  filesTouched?: string[];
  nextSteps?: string[];
  rank: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceStats {
  totalMemories: number;
  pinnedMemories: number;
  decisionsCount: number;
  activeTasksCount: number;
  blockedTasksCount: number;
  handoffsCount: number;
}

export interface ProjectDashboard {
  workspaces: WorkspaceRecord[];
  activeWorkspace: WorkspaceRecord | null;
  memories: MemoryRecord[];
  tasks: TaskRecord[];
  handoffs: SessionHandoffRecord[];
  stats: WorkspaceStats;
  initialQuery?: string;
  initialHits?: SearchHit[] | null;
}
