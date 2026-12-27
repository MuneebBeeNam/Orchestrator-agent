import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AgentRole,
  OrchestrationRunRecord,
  PlanArtifact,
  ProviderId,
  ProviderSessionKey,
  SlotConfig,
  WorkspaceSession,
} from '../types.js';

export function providerSessionKey(provider: ProviderId, role: AgentRole): ProviderSessionKey {
  return `${provider}:${role === 'implementer' ? 'implementer' : 'planner'}`;
}

export function listSessionProviders(session: WorkspaceSession): ProviderId[] {
  const ids = Object.keys(session.providerSessions).map((key) => key.split(':')[0] as ProviderId);
  return [...new Set(ids)];
}

/** Older files stored one session per provider without its role, which is unsafe to resume. */
function parseWorkspaceSession(raw: string): WorkspaceSession {
  const session = JSON.parse(raw) as WorkspaceSession;
  return {
    ...session,
    providerSessions: Object.fromEntries(
      Object.entries(session.providerSessions ?? {}).filter(([key]) => key.includes(':')),
    ),
  };
}

export function getWorkspaceOrchestratorDir(cwd: string): string {
  return path.join(cwd, '.orchestrator');
}

export function getPlansDir(cwd: string): string {
  return path.join(getWorkspaceOrchestratorDir(cwd), 'plans');
}

export function getSessionsDir(cwd: string): string {
  return path.join(getWorkspaceOrchestratorDir(cwd), 'sessions');
}

/**
 * Creates a folder in `.orchestrator/`. Its own ignore file keeps plans and session history out of
 * the user's commits without touching the project's `.gitignore`.
 */
async function ensureOrchestratorDir(cwd: string, dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  await fs
    .writeFile(path.join(getWorkspaceOrchestratorDir(cwd), '.gitignore'), '*\n', { flag: 'wx' })
    .catch(() => undefined);
}

export function slugify(input: string, maxLength = 42): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/, '');
  return cleaned.length > 0 ? cleaned : 'task';
}

function formatTimestampForFile(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

function renderPlanMarkdown(artifact: PlanArtifact): string {
  const frontmatter = [
    '---',
    `id: ${JSON.stringify(artifact.id)}`,
    `createdAt: ${JSON.stringify(artifact.createdAt)}`,
    `updatedAt: ${JSON.stringify(artifact.updatedAt)}`,
    `planner: ${JSON.stringify(`${artifact.planner.provider}:${artifact.planner.model} (${artifact.planner.effort})`)}`,
    `status: ${JSON.stringify(artifact.status)}`,
    `task: ${JSON.stringify(artifact.task)}`,
    '---',
    '',
  ].join('\n');

  return `${frontmatter}${artifact.content.trim()}\n`;
}

export function stripPlanFrontmatter(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return normalized.trim();
  }
  const endIdx = normalized.indexOf('\n---\n', 4);
  if (endIdx === -1) {
    return normalized.trim();
  }
  return normalized.slice(endIdx + 5).trim();
}

export async function savePlanArtifact(
  cwd: string,
  params: {
    task: string;
    planner: SlotConfig;
    content: string;
    existing?: PlanArtifact;
    status?: PlanArtifact['status'];
  },
): Promise<PlanArtifact> {
  const now = new Date();
  const iso = now.toISOString();
  const plansDir = getPlansDir(cwd);
  await ensureOrchestratorDir(cwd, plansDir);

  const artifact: PlanArtifact = params.existing
    ? {
        ...params.existing,
        updatedAt: iso,
        planner: params.planner,
        status: params.status ?? params.existing.status,
        content: params.content.trim(),
      }
    : (() => {
        const slug = slugify(params.task);
        const id = `${formatTimestampForFile(now)}-${slug}`;
        const filePath = path.join(plansDir, `${id}.md`);
        return {
          id,
          slug,
          filePath,
          createdAt: iso,
          updatedAt: iso,
          task: params.task,
          planner: params.planner,
          status: params.status ?? 'draft',
          content: params.content.trim(),
        };
      })();

  await fs.writeFile(artifact.filePath, renderPlanMarkdown(artifact), 'utf8');
  return artifact;
}

export async function reloadPlanArtifact(artifact: PlanArtifact): Promise<PlanArtifact> {
  const raw = await fs.readFile(artifact.filePath, 'utf8');
  return {
    ...artifact,
    updatedAt: new Date().toISOString(),
    content: stripPlanFrontmatter(raw),
  };
}

export async function listPlanFiles(
  cwd: string,
): Promise<Array<{ name: string; filePath: string; mtimeMs: number }>> {
  const plansDir = getPlansDir(cwd);
  try {
    const entries = await fs.readdir(plansDir);
    const mdFiles = entries.filter((name) => name.endsWith('.md'));
    const stats = await Promise.all(
      mdFiles.map(async (name) => {
        const filePath = path.join(plansDir, name);
        const st = await fs.stat(filePath);
        return { name, filePath, mtimeMs: st.mtimeMs };
      }),
    );
    return stats.sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return [];
  }
}

export async function createWorkspaceSession(cwd: string): Promise<WorkspaceSession> {
  const now = new Date().toISOString();
  const id = `orch-${crypto.randomBytes(4).toString('hex')}`;
  const session: WorkspaceSession = {
    id,
    cwd,
    createdAt: now,
    updatedAt: now,
    providerSessions: {},
    runs: [],
  };
  await saveWorkspaceSession(cwd, session);
  return session;
}

export async function saveWorkspaceSession(cwd: string, session: WorkspaceSession): Promise<void> {
  const sessionsDir = getSessionsDir(cwd);
  await ensureOrchestratorDir(cwd, sessionsDir);
  const updated: WorkspaceSession = {
    ...session,
    updatedAt: new Date().toISOString(),
  };
  const filePath = path.join(sessionsDir, `${session.id}.json`);
  await fs.writeFile(filePath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
}

export async function loadWorkspaceSession(
  cwd: string,
  sessionId: string,
): Promise<WorkspaceSession | null> {
  const filePath = path.join(getSessionsDir(cwd), `${sessionId}.json`);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return parseWorkspaceSession(raw);
  } catch {
    return null;
  }
}

export async function listWorkspaceSessions(cwd: string): Promise<WorkspaceSession[]> {
  const sessionsDir = getSessionsDir(cwd);
  try {
    const entries = await fs.readdir(sessionsDir);
    const jsonFiles = entries.filter((name) => name.endsWith('.json'));
    const sessions = await Promise.all(
      jsonFiles.map(async (name) => {
        try {
          const raw = await fs.readFile(path.join(sessionsDir, name), 'utf8');
          return parseWorkspaceSession(raw);
        } catch {
          return null;
        }
      }),
    );
    return sessions
      .filter((s): s is WorkspaceSession => s !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch {
    return [];
  }
}

export function attachProviderSessionId(
  session: WorkspaceSession,
  key: ProviderSessionKey,
  nativeSessionId: string,
): WorkspaceSession {
  return {
    ...session,
    updatedAt: new Date().toISOString(),
    providerSessions: {
      ...session.providerSessions,
      [key]: nativeSessionId,
    },
  };
}

export function upsertRunRecord(
  session: WorkspaceSession,
  record: OrchestrationRunRecord,
): WorkspaceSession {
  const existingIdx = session.runs.findIndex((r) => r.id === record.id);
  const runs = [...session.runs];
  if (existingIdx >= 0) {
    runs[existingIdx] = record;
  } else {
    runs.push(record);
  }
  return {
    ...session,
    updatedAt: new Date().toISOString(),
    runs,
  };
}

export async function saveCompactionArtifact(
  cwd: string,
  sessionId: string,
  summary: string,
): Promise<string> {
  const sessionsDir = getSessionsDir(cwd);
  await ensureOrchestratorDir(cwd, sessionsDir);
  const filePath = path.join(sessionsDir, `${sessionId}.compact.md`);
  const content = [
    '---',
    `sessionId: ${JSON.stringify(sessionId)}`,
    `compactedAt: ${JSON.stringify(new Date().toISOString())}`,
    '---',
    '',
    summary.trim(),
    '',
  ].join('\n');
  await fs.writeFile(filePath, content, 'utf8');
  return filePath;
}

export function applySessionCompaction(
  session: WorkspaceSession,
  summary: string,
): WorkspaceSession {
  const now = new Date().toISOString();
  return {
    ...session,
    updatedAt: now,
    providerSessions: {},
    compactedContext: summary.trim(),
    compactedAt: now,
    compactedCount: (session.compactedCount ?? 0) + 1,
    compactedDeliveredTo: [],
  };
}

export function markCompactionDelivered(
  session: WorkspaceSession,
  key: ProviderSessionKey,
): WorkspaceSession {
  const delivered = session.compactedDeliveredTo ?? [];
  if (delivered.includes(key)) {
    return session;
  }
  return {
    ...session,
    updatedAt: new Date().toISOString(),
    compactedDeliveredTo: [...delivered, key],
  };
}
