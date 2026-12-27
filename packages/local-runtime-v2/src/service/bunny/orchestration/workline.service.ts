import type { BunnyDb } from '../../../infra/db/bunny-store.js';
import { sql } from '../../../infra/db/sql.js';
import type { SessionSystemOwner, SpaceContextWrite } from '../../session-system/index.js';
import type { BunnyWorkline, WorklineInput } from '../contracts.js';

interface SpaceRow {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly objective: string;
  readonly context: { id: string; name: string; path: string; kind: string }[];
  readonly projects: string[];
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

const SPACE_COLUMNS = sql.literal(`
  id AS id,
  name AS name,
  color AS color,
  objective AS objective,
  context_json AS context,
  projects_json AS projects,
  created_at_ms AS createdAtMs,
  updated_at_ms AS updatedAtMs
`);

type Library = SessionSystemOwner['artifactCatalog']['library'];
function workline(space: SpaceRow): BunnyWorkline {
  return {
    id: space.id,
    name: space.name,
    goal: space.objective,
    projects: space.projects,
    context: space.context,
    createdAt: space.createdAtMs,
    updatedAt: space.updatedAtMs,
  };
}
/** Spaces live in the Bunny database only. */
export async function readBunnyWorklines(db: BunnyDb): Promise<BunnyWorkline[]> {
  return db
    .all<{
      id: string;
      name: string;
      color: string;
      objective: string;
      context: string;
      projects: string;
      createdAtMs: number;
      updatedAtMs: number;
    }>(
      sql`
        SELECT ${SPACE_COLUMNS}
        FROM local_runtime_task_spaces
        ORDER BY created_at_ms DESC, id ASC
      `,
    )
    .map((row) =>
      workline({
        ...row,
        context: JSON.parse(row.context) as { id: string; name: string; path: string; kind: string }[],
        projects: JSON.parse(row.projects) as string[],
      }),
    );
}

/** Bunny and mavis space share the artifact catalog's space owner. */
export class BunnyWorklineService {
  constructor(
    private readonly library: Library,
    private readonly changed: (workline: BunnyWorkline) => void,
  ) {}
  async list(): Promise<BunnyWorkline[]> {
    return this.library.summary().spaces.map(workline);
  }
  directory(id: string): string {
    return this.library.directory(id);
  }
  sessionSpace(sessionId: string): string | undefined {
    return this.library.sessionSpace(sessionId);
  }
  sessionSpaces(): ReadonlyMap<string, string> {
    return this.library.spaceLinks();
  }
  async get(id: string) {
    const detail = this.library.getSpace(id);
    const context = this.library.readContext(id);
    return {
      space: workline(detail.space),
      directory: context.directory,
      context: { summary: context.summary, revision: context.revision, source: context.source },
      sessions: detail.sessions,
    };
  }
  /** The space's context.md: `<goal>` mirrors the space goal, `<summary>` is Bunny's. */
  readContext(id: string) {
    return this.library.readContext(id);
  }
  /**
   * A changed brief is announced as `workline.updated` so the panel reads it again. The space
   * row is published as stored: the brief is not an edit of the item, so `updatedAt` and the
   * item's place in the list stay where they were.
   */
  async writeContext(
    id: string,
    input: { readonly revision: string; readonly signal?: AbortSignal } & SpaceContextWrite,
  ) {
    const written = await this.library.writeContext({ id, ...input });
    if (written.changed) this.publish(this.library.getSpace(id).space);
    return written;
  }
  async create(input: WorklineInput): Promise<BunnyWorkline> {
    return this.publish((await this.library.saveSpace({ ...input, objective: input.goal })).space);
  }
  async update(id: string, input: Partial<WorklineInput>): Promise<BunnyWorkline> {
    const current = this.library.getSpace(id).space;
    const saved = await this.library.saveSpace({
      ...input,
      id,
      name: input.name ?? current.name,
      objective: input.goal,
    });
    return this.publish(saved.space);
  }
  async linkSession(id: string, sessionId: string): Promise<void> {
    this.library.linkSession({ id, sessionId });
  }
  private publish(space: Parameters<typeof workline>[0]): BunnyWorkline {
    const value = workline(space);
    try {
      this.changed(value);
    } catch {
      /* durable state already committed */
    }
    return value;
  }
}
