import { execFile } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import type {
  Task,
  Project,
  TaskFilters,
  ProjectFilters,
  CreateTaskOptions,
  UpdateTaskOptions,
  CreateProjectOptions,
  UpdateProjectOptions,
  Perspective,
  Tag,
  TagListOptions,
  TagStats,
  TaskStats,
  ProjectStats,
  CreateTagOptions,
  UpdateTagOptions,
  Folder,
  FolderFilters,
} from '../types.js';
import {
  attachmentScript,
  editsScript,
  snapshotScript,
  type Edit,
  type EditResult,
  type PerspectiveLayout,
  type Snapshot,
  type TagPlace,
} from './snapshot.js';

const execFileAsync = promisify(execFile);

export class OmniFocus {
  private readonly PROJECT_STATUS_MAP = {
    active: 'Active',
    'on hold': 'OnHold',
    dropped: 'Dropped',
  } as const;

  private readonly OMNI_HELPERS = `
    function serializeTask(task) {
      const containingProject = task.containingProject;
      const tagNames = task.tags.map(t => t.name);

      return {
        id: task.id.primaryKey,
        name: task.name,
        note: task.note || null,
        completed: task.completed,
        dropped: task.dropDate !== null,
        effectivelyActive: task.effectiveActive,
        flagged: task.flagged,
        project: containingProject ? containingProject.name : null,
        tags: tagNames,
        defer: task.deferDate ? task.deferDate.toISOString() : null,
        due: task.dueDate ? task.dueDate.toISOString() : null,
        planned: task.plannedDate ? task.plannedDate.toISOString() : null,
        estimatedMinutes: task.estimatedMinutes || null,
        completionDate: task.completionDate ? task.completionDate.toISOString() : null,
        added: task.added ? task.added.toISOString() : null,
        modified: task.modified ? task.modified.toISOString() : null
      };
    }

    function serializeProject(project) {
      const parentFolder = project.parentFolder;
      const allTasks = project.flattenedTasks;
      const remainingTasks = allTasks.filter(t => !t.completed);
      const tagNames = project.tags.map(t => t.name);

      return {
        id: project.id.primaryKey,
        name: project.name,
        note: project.note || null,
        status: projectStatusToString(project.status),
        folder: parentFolder ? parentFolder.name : null,
        sequential: project.sequential,
        taskCount: allTasks.length,
        remainingCount: remainingTasks.length,
        tags: tagNames
      };
    }

    function findTask(idOrName) {
      for (const task of flattenedTasks) {
        if (task.id.primaryKey === idOrName || task.name === idOrName) {
          return task;
        }
      }
      throw new Error("Task not found: " + idOrName);
    }

    function findProject(idOrName) {
      for (const project of flattenedProjects) {
        if (project.id.primaryKey === idOrName || project.name === idOrName) {
          return project;
        }
      }
      throw new Error("Project not found: " + idOrName);
    }

    function getTagPath(tag) {
      const parts = [tag.name];
      let current = tag.parent;
      while (current) {
        parts.unshift(current.name);
        current = current.parent;
      }
      return parts.join('/');
    }

    function findTag(idOrName) {
      for (const tag of flattenedTags) {
        if (tag.id.primaryKey === idOrName) {
          return tag;
        }
      }

      if (idOrName.includes('/')) {
        for (const tag of flattenedTags) {
          if (getTagPath(tag) === idOrName) {
            return tag;
          }
        }
        throw new Error("Tag not found: " + idOrName);
      }

      const matches = flattenedTags.filter(tag => tag.name === idOrName);

      if (matches.length === 0) {
        throw new Error("Tag not found: " + idOrName);
      }

      if (matches.length > 1) {
        const paths = matches.map(getTagPath);
        throw new Error("Multiple tags found with name '" + idOrName + "'. Please use full path:\\n  " + paths.join('\\n  ') + "\\nOr use tag ID: " + matches.map(t => t.id.primaryKey).join(', '));
      }

      return matches[0];
    }

    function findByName(collection, name, typeName) {
      for (const item of collection) {
        if (item.name === name) {
          return item;
        }
      }
      throw new Error(typeName + " not found: " + name);
    }

    function assignTags(target, tagNames) {
      for (const tagName of tagNames) {
        const tag = findTag(tagName);
        target.addTag(tag);
      }
    }

    function replaceTagsOn(target, tagNames) {
      target.clearTags();
      assignTags(target, tagNames);
    }

    function statusToString(status, StatusEnum) {
      if (status === StatusEnum.Active) return 'active';
      if (status === StatusEnum.OnHold) return 'on hold';
      if (status === StatusEnum.Dropped) return 'dropped';
      if (status === StatusEnum.Done) return 'done';
      return 'dropped';
    }

    function stringToStatus(str, StatusEnum) {
      if (str === 'active') return StatusEnum.Active;
      if (str === 'on hold') return StatusEnum.OnHold;
      return StatusEnum.Dropped;
    }

    const projectStatusToString = (status) => statusToString(status, Project.Status);
    const tagStatusToString = (status) => statusToString(status, Tag.Status);
    const folderStatusToString = (status) => {
      if (status === Folder.Status.Active) return 'active';
      return 'dropped';
    };
    const stringToProjectStatus = (str) => stringToStatus(str, Project.Status);
    const stringToTagStatus = (str) => stringToStatus(str, Tag.Status);

    function serializeFolder(folder, includeDropped = false) {
      let childFolders = folder.folders;
      if (!includeDropped) {
        childFolders = childFolders.filter(c => c.effectiveActive);
      }

      return {
        id: folder.id.primaryKey,
        name: folder.name,
        status: folderStatusToString(folder.status),
        effectivelyActive: folder.effectiveActive,
        parent: folder.parent ? folder.parent.name : null,
        projectCount: folder.projects.length,
        remainingProjectCount: folder.projects.filter(p => p.effectiveActive).length,
        folderCount: folder.folders.length,
        children: childFolders.map(child => serializeFolder(child, includeDropped))
      };
    }

    function computeTopItems(items, keyFn, topN = 5) {
      return items
        .sort((a, b) => b[keyFn] - a[keyFn])
        .slice(0, topN)
        .map(item => ({ name: item.name, [keyFn]: item[keyFn] }));
    }

    function computeAverage(total, count) {
      return count > 0 ? Math.round((total / count) * 10) / 10 : 0;
    }

    function serializeTag(tag, activeOnly = false) {
      const tasks = tag.tasks;
      const remainingTasks = tag.remainingTasks;
      const includedTasks = activeOnly ? remainingTasks : tasks;

      const dates = [];
      if (tag.added) dates.push(tag.added);
      if (tag.modified) dates.push(tag.modified);

      for (const task of includedTasks) {
        if (task.added) dates.push(task.added);
        if (task.modified) dates.push(task.modified);
        if (!activeOnly && task.completionDate) dates.push(task.completionDate);
        if (!activeOnly && task.effectiveCompletionDate) dates.push(task.effectiveCompletionDate);
      }

      const lastActivity = dates.length > 0
        ? dates.reduce((latest, current) => current > latest ? current : latest)
        : null;

      return {
        id: tag.id.primaryKey,
        name: tag.name,
        taskCount: includedTasks.length,
        remainingTaskCount: remainingTasks.length,
        added: tag.added ? tag.added.toISOString() : null,
        modified: tag.modified ? tag.modified.toISOString() : null,
        lastActivity: lastActivity ? lastActivity.toISOString() : null,
        active: tag.active,
        status: tagStatusToString(tag.status),
        parent: tag.parent ? tag.parent.name : null,
        children: tag.children.map(c => c.name),
        allowsNextAction: tag.allowsNextAction
      };
    }
  `;

  private async executeJXA(
    script: string,
    timeoutMs = 30000,
    maxBuffer = 10 * 1024 * 1024
  ): Promise<string> {
    const osascript = execFileAsync('osascript', ['-l', 'JavaScript', '-'], {
      timeout: timeoutMs,
      maxBuffer,
    });
    // osascript's exit status reports failures; ignore EPIPE if it exits before reading stdin.
    osascript.child.stdin?.on('error', () => {});
    osascript.child.stdin?.end(script);

    const { stdout } = await osascript;
    return stdout.trim();
  }

  private escapeString(str: string): string {
    return str
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
  }

  private wrapOmniScript(omniScript: string): string {
    return `
      const app = Application('OmniFocus');
      app.includeStandardAdditions = true;
      const result = app.evaluateJavascript(${JSON.stringify(omniScript.trim())});
      result;
    `.trim();
  }

  private buildTaskFilters(filters: TaskFilters): string {
    const conditions: string[] = [];

    if (!filters.includeCompleted) {
      conditions.push('if (task.completed) continue;');
    }
    if (!filters.includeDropped) {
      conditions.push('if (!task.effectiveActive) continue;');
    }
    if (filters.flagged) {
      conditions.push('if (!task.flagged) continue;');
      conditions.push('if (task.taskStatus !== Task.Status.Available) continue;');
    }
    if (filters.project) {
      conditions.push(`
        if (!task.containingProject || task.containingProject.name !== "${this.escapeString(filters.project)}") {
          continue;
        }
      `);
    }
    if (filters.tag) {
      conditions.push(`
        if (!task.tags.some(t => t.name === "${this.escapeString(filters.tag)}")) {
          continue;
        }
      `);
    }

    return conditions.join('\n    ');
  }

  private buildProjectFilters(filters: ProjectFilters): string {
    const conditions: string[] = [];

    if (!filters.includeDropped) {
      conditions.push(
        'if (project.status === Project.Status.Dropped || project.status === Project.Status.Done) continue;'
      );
      conditions.push(
        'if (project.parentFolder && !project.parentFolder.effectiveActive) continue;'
      );
    }
    if (filters.status) {
      const statusCheck = this.PROJECT_STATUS_MAP[filters.status];
      conditions.push(`if (project.status !== Project.Status.${statusCheck}) continue;`);
    }
    if (filters.folder) {
      conditions.push(
        `if (!project.parentFolder || project.parentFolder.name !== "${this.escapeString(filters.folder)}") continue;`
      );
    }

    return conditions.join('\n    ');
  }

  private buildTaskUpdates(options: UpdateTaskOptions): string {
    const updates: string[] = [];

    if (options.name !== undefined) {
      updates.push(`task.name = "${this.escapeString(options.name)}";`);
    }
    if (options.note !== undefined) {
      updates.push(`task.note = "${this.escapeString(options.note)}";`);
    }
    if (options.flagged !== undefined) {
      updates.push(`task.flagged = ${options.flagged};`);
    }
    if (options.completed !== undefined) {
      updates.push(options.completed ? 'task.markComplete();' : 'task.markIncomplete();');
    }
    if (options.dropped !== undefined) {
      updates.push(
        options.dropped ? 'task.drop(false, null);' : 'if (task.dropDate) task.active = true;'
      );
    }
    if (options.estimatedMinutes !== undefined) {
      updates.push(`task.estimatedMinutes = ${options.estimatedMinutes};`);
    }
    if (options.defer !== undefined) {
      updates.push(
        options.defer
          ? `task.deferDate = new Date(${JSON.stringify(options.defer)});`
          : 'task.deferDate = null;'
      );
    }
    if (options.due !== undefined) {
      updates.push(
        options.due
          ? `task.dueDate = new Date(${JSON.stringify(options.due)});`
          : 'task.dueDate = null;'
      );
    }
    if (options.planned !== undefined) {
      updates.push(
        options.planned
          ? `task.plannedDate = new Date(${JSON.stringify(options.planned)});`
          : 'task.plannedDate = null;'
      );
    }
    if (options.project !== undefined && options.project) {
      updates.push(`
        const targetProject = findByName(flattenedProjects, "${this.escapeString(options.project)}", "Project");
        moveTasks([task], targetProject);
      `);
    }
    if (options.tags !== undefined) {
      updates.push(`replaceTagsOn(task, ${JSON.stringify(options.tags)});`);
    }

    return updates.join('\n    ');
  }

  private buildTagUpdates(options: UpdateTagOptions): string {
    const updates: string[] = [];

    if (options.name !== undefined) {
      updates.push(`tag.name = "${this.escapeString(options.name)}";`);
    }
    if (options.status !== undefined) {
      updates.push(`tag.status = stringToTagStatus("${options.status}");`);
    }

    return updates.join('\n    ');
  }

  private buildProjectUpdates(options: UpdateProjectOptions): string {
    const updates: string[] = [];

    if (options.name !== undefined) {
      updates.push(`project.name = "${this.escapeString(options.name)}";`);
    }
    if (options.note !== undefined) {
      updates.push(`project.note = "${this.escapeString(options.note)}";`);
    }
    if (options.sequential !== undefined) {
      updates.push(`project.sequential = ${options.sequential};`);
    }
    if (options.status !== undefined) {
      updates.push(`project.status = stringToProjectStatus("${options.status}");`);
    }
    if (options.folder !== undefined && options.folder) {
      updates.push(`
        const targetFolder = findByName(flattenedFolders, "${this.escapeString(options.folder)}", "Folder");
        moveProjects([project], targetFolder);
      `);
    }
    if (options.tags !== undefined) {
      updates.push(`replaceTagsOn(project, ${JSON.stringify(options.tags)});`);
    }

    return updates.join('\n    ');
  }

  async getSnapshot(): Promise<Snapshot> {
    const [output, locations] = await Promise.all([
      this.executeJXA(this.wrapOmniScript(snapshotScript()), 60000),
      this.tagLocations(),
    ]);
    return this.finishSnapshot(JSON.parse(output), locations);
  }

  /**
   * Runs a batch of edits and returns a fresh snapshot. Tag locations exist only
   * in OmniFocus's AppleScript dictionary, so those edits run first, through
   * AppleScript, and the rest run through Omni Automation.
   */
  async applyEdits(edits: Edit[]): Promise<EditResult> {
    for (const e of edits) {
      if (e.op !== 'tag.setLocation') continue;
      try {
        await this.setTagPlace(e.id, e.location);
      } catch (err) {
        const snapshot = await this.getSnapshot();
        return {
          error: `Could not set the tag location: ${(err as Error).message}`,
          created: [],
          snapshot,
        };
      }
    }
    const rest = edits.filter((e) => e.op !== 'tag.setLocation');
    const [output, locations] = await Promise.all([
      this.executeJXA(this.wrapOmniScript(editsScript(rest)), 60000),
      // Read after the AppleScript edits above, which have finished by now.
      this.tagLocations(),
    ]);
    const result = JSON.parse(output) as EditResult;
    result.snapshot = await this.finishSnapshot(result.snapshot, locations);
    return result;
  }

  private async finishSnapshot(
    snap: Snapshot,
    locations: Map<string, TagPlace>
  ): Promise<Snapshot> {
    for (const g of snap.tags) g.location = locations.get(g.id) ?? null;
    await Promise.all(
      snap.perspectives.map(async (p) => {
        if (p.plist) p.layout = layoutOf(await decodePlist(p.plist).catch(() => null));
        delete p.plist;
      })
    );
    return snap;
  }

  private async tagLocations(): Promise<Map<string, TagPlace>> {
    const out = await this.executeJXA(`
      const tags = Application('OmniFocus').defaultDocument.flattenedTags;
      JSON.stringify({ ids: tags.id(), locations: tags.location() });
    `);
    const { ids, locations } = JSON.parse(out || '{"ids":[],"locations":[]}') as {
      ids: string[];
      locations: ({
        name?: string;
        latitude: number;
        longitude: number;
        radius?: number;
        trigger?: string;
      } | null)[];
    };
    const map = new Map<string, TagPlace>();
    ids.forEach((id, i) => {
      const l = locations[i];
      // A cleared location still reads back as a record with just its trigger.
      if (!l || typeof l.latitude !== 'number' || typeof l.longitude !== 'number') return;
      map.set(id, {
        name: l.name ?? '',
        latitude: l.latitude,
        longitude: l.longitude,
        radius: l.radius ?? null,
        trigger:
          l.trigger === 'notify when arriving'
            ? 'arriving'
            : l.trigger === 'notify when leaving'
              ? 'leaving'
              : null,
      });
    });
    return map;
  }

  /** Values travel as arguments, never inside the script text. */
  private async setTagPlace(
    id: string,
    location: {
      name: string;
      latitude: number;
      longitude: number;
      radius: number | null;
      trigger: 'arriving' | 'leaving';
    } | null
  ): Promise<void> {
    const script = `
      on run argv
        tell application "OmniFocus" to tell default document
          set t to first flattened tag whose id is (item 1 of argv)
          set lat to (item 3 of argv) as real
          set lon to (item 4 of argv) as real
          set rad to (item 5 of argv) as real
          if item 6 of argv is "leaving" then
            set location of t to {name:item 2 of argv, latitude:lat, longitude:lon, radius:rad, trigger:notify when leaving}
          else
            set location of t to {name:item 2 of argv, latitude:lat, longitude:lon, radius:rad, trigger:notify when arriving}
          end if
        end tell
      end run`;
    if (!location) {
      // Clearing leaves a record holding only the trigger; tagLocations() reads that as no location.
      await execFileAsync(
        'osascript',
        [
          '-e',
          'on run argv\ntell application "OmniFocus" to tell default document to set location of (first flattened tag whose id is (item 1 of argv)) to missing value\nend run',
          id,
        ],
        { timeout: 30000 }
      );
      return;
    }
    const args = [
      id,
      location.name,
      String(location.latitude),
      String(location.longitude),
      String(location.radius ?? 0.2),
      location.trigger,
    ];
    await execFileAsync('osascript', ['-e', script, ...args], { timeout: 30000 });
  }

  /** One embedded attachment's bytes. */
  async getAttachment(taskId: string, index: number): Promise<{ name: string; data: Buffer }> {
    const out = JSON.parse(
      await this.executeJXA(
        this.wrapOmniScript(attachmentScript(taskId, index)),
        120000,
        512 * 1024 * 1024
      )
    );
    return { name: out.name, data: Buffer.from(out.base64, 'base64') };
  }

  /** A custom perspective's settings, as stored in its file representation. */
  async getPerspectiveInfo(id: string): Promise<Record<string, unknown>> {
    const b64 = await this.executeJXA(
      this.wrapOmniScript(`(() => {
        const p = Perspective.Custom.byIdentifier(${JSON.stringify(id)});
        if (!p) throw new Error('Perspective not found: ' + ${JSON.stringify(id)});
        const info = p.fileWrapper().children.find((c) => /^Info.*\\.plist$/.test(c.preferredFilename || ''));
        return info && info.contents ? info.contents.toBase64() : '';
      })();`)
    );
    if (!b64) throw new Error('This perspective has no settings file');
    return decodePlist(b64);
  }

  /**
   * Creates or replaces a custom perspective. Omni Automation cannot create one,
   * but OmniFocus imports a .ofocus-perspective file opened in it, replacing
   * the perspective with the same uuid. Resolves once OmniFocus shows it.
   */
  async importPerspective(
    info: Record<string, unknown> & { uuid: string; name: string }
  ): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), 'of-perspective-'));
    try {
      const bundle = join(dir, `${info.name.replace(/[/:]/g, '-')}.ofocus-perspective`);
      const json = join(dir, 'info.json');
      writeFileSync(json, JSON.stringify(info));
      await execFileAsync('mkdir', [bundle]);
      await execFileAsync('plutil', [
        '-convert',
        'xml1',
        '-o',
        join(bundle, 'Info-v3.plist'),
        json,
      ]);
      const windowCount = Number(
        await this.executeJXA(this.wrapOmniScript('document.windows.length'))
      );
      await execFileAsync('open', ['-g', '-a', 'OmniFocus', bundle]);
      const uuid = JSON.stringify(info.uuid);
      const check = this.wrapOmniScript(
        `(() => { const p = Perspective.Custom.byIdentifier(${uuid}); return p && p.name === ${JSON.stringify(info.name)} ? 'yes' : 'no'; })();`
      );
      // Opening the file also opens an OmniFocus window on the perspective; close the
      // windows the import added (only those showing it), leaving the user's own.
      const closeNew = this.wrapOmniScript(`(() => {
        let extra = document.windows.length - ${windowCount};
        for (const w of document.windows.slice()) {
          if (extra <= 0) break;
          const p = w.perspective;
          if (p && p.identifier === ${uuid}) { w.close(); extra--; }
        }
        return String(document.windows.length - ${windowCount});
      })();`);
      let imported = false;
      for (let i = 0; i < 60; i++) {
        if (!imported) imported = (await this.executeJXA(check)) === 'yes';
        // The window can appear just after the perspective does, so keep checking briefly.
        if (imported && (await this.executeJXA(closeNew)) === '0' && i >= 8) return;
        await new Promise((r) => setTimeout(r, 250));
      }
      if (!imported) throw new Error('OmniFocus did not import the perspective within 15 seconds');
    } finally {
      // OmniFocus copies the file on import; give it a moment before removing it.
      setTimeout(() => rmSync(dir, { recursive: true, force: true }), 5000).unref();
    }
  }

  async listTasks(filters: TaskFilters = {}): Promise<Task[]> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const results = [];
        for (const task of flattenedTasks) {
          ${this.buildTaskFilters(filters)}
          results.push(serializeTask(task));
        }
        return JSON.stringify(results);
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async createTask(options: CreateTaskOptions): Promise<Task> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        ${
          options.project
            ? `const targetProject = findByName(flattenedProjects, "${this.escapeString(options.project)}", "Project");
             const task = new Task("${this.escapeString(options.name)}", targetProject);`
            : `const task = new Task("${this.escapeString(options.name)}");`
        }

        ${options.note ? `task.note = "${this.escapeString(options.note)}";` : ''}
        ${options.flagged ? 'task.flagged = true;' : ''}
        ${options.estimatedMinutes ? `task.estimatedMinutes = ${options.estimatedMinutes};` : ''}
        ${options.defer ? `task.deferDate = new Date(${JSON.stringify(options.defer)});` : ''}
        ${options.due ? `task.dueDate = new Date(${JSON.stringify(options.due)});` : ''}
        ${options.planned ? `task.plannedDate = new Date(${JSON.stringify(options.planned)});` : ''}
        ${options.tags && options.tags.length > 0 ? `assignTags(task, ${JSON.stringify(options.tags)});` : ''}

        return JSON.stringify(serializeTask(task));
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async updateTask(idOrName: string, options: UpdateTaskOptions): Promise<Task> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const task = findTask("${this.escapeString(idOrName)}");
        ${this.buildTaskUpdates(options)}
        return JSON.stringify(serializeTask(task));
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async deleteTask(idOrName: string): Promise<void> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        deleteObject(findTask("${this.escapeString(idOrName)}"));
      })();
    `;

    await this.executeJXA(this.wrapOmniScript(omniScript));
  }

  async listProjects(filters: ProjectFilters = {}): Promise<Project[]> {
    const filterCode = this.buildProjectFilters(filters);
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const results = [];
        for (const project of flattenedProjects) {
          ${filterCode}
          results.push(serializeProject(project));
        }
        return JSON.stringify(results);
      })();
    `;
    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async createProject(options: CreateProjectOptions): Promise<Project> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        ${
          options.folder
            ? `const targetFolder = findByName(flattenedFolders, "${this.escapeString(options.folder)}", "Folder");
             const project = new Project("${this.escapeString(options.name)}", targetFolder);`
            : `const project = new Project("${this.escapeString(options.name)}");`
        }

        ${options.note ? `project.note = "${this.escapeString(options.note)}";` : ''}
        ${options.sequential !== undefined ? `project.sequential = ${options.sequential};` : ''}
        ${options.status ? `project.status = stringToProjectStatus("${options.status}");` : ''}
        ${options.tags && options.tags.length > 0 ? `assignTags(project, ${JSON.stringify(options.tags)});` : ''}

        return JSON.stringify(serializeProject(project));
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async updateProject(idOrName: string, options: UpdateProjectOptions): Promise<Project> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const project = findProject("${this.escapeString(idOrName)}");
        ${this.buildProjectUpdates(options)}
        return JSON.stringify(serializeProject(project));
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async deleteProject(idOrName: string): Promise<void> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        deleteObject(findProject("${this.escapeString(idOrName)}"));
      })();
    `;

    await this.executeJXA(this.wrapOmniScript(omniScript));
  }

  async listInboxTasks(): Promise<Task[]> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const results = [];
        inbox.apply(task => {
          if (!task.completed && task.effectiveActive) results.push(serializeTask(task));
        });
        return JSON.stringify(results);
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async getInboxCount(): Promise<number> {
    const tasks = await this.listInboxTasks();
    return tasks.length;
  }

  async searchTasks(query: string): Promise<Task[]> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const results = [];
        const searchQuery = "${this.escapeString(query)}".toLowerCase();

        for (const task of flattenedTasks) {
          if (task.completed) continue;
          if (!task.effectiveActive) continue;

          const name = task.name.toLowerCase();
          const note = (task.note || '').toLowerCase();

          if (name.includes(searchQuery) || note.includes(searchQuery)) {
            results.push(serializeTask(task));
          }
        }

        return JSON.stringify(results);
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async getTask(idOrName: string): Promise<Task> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const task = findTask("${this.escapeString(idOrName)}");
        return JSON.stringify(serializeTask(task));
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async getProject(idOrName: string): Promise<Project> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const project = findProject("${this.escapeString(idOrName)}");
        return JSON.stringify(serializeProject(project));
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async listPerspectives(): Promise<Perspective[]> {
    const omniScript = `
      (() => {
        const results = [];

        const builtInNames = ['Inbox', 'Flagged', 'Forecast', 'Projects', 'Tags', 'Nearby', 'Review'];
        for (const name of builtInNames) {
          results.push({ id: name, name: name });
        }

        const customPerspectives = Perspective.Custom.all;
        for (const perspective of customPerspectives) {
          results.push({ id: perspective.name, name: perspective.name });
        }

        return JSON.stringify(results);
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async getPerspectiveTasks(perspectiveName: string): Promise<Task[]> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const doc = document;
        const windows = doc.windows;

        if (windows.length === 0) {
          throw new Error("No OmniFocus window is open. Please open an OmniFocus window and try again.");
        }

        const win = windows[0];
        const perspectiveName = "${this.escapeString(perspectiveName)}";

        const builtInPerspectives = {
          'inbox': Perspective.BuiltIn.Inbox,
          'flagged': Perspective.BuiltIn.Flagged,
          'forecast': Perspective.BuiltIn.Forecast,
          'projects': Perspective.BuiltIn.Projects,
          'tags': Perspective.BuiltIn.Tags,
          'nearby': Perspective.BuiltIn.Nearby,
          'review': Perspective.BuiltIn.Review
        };

        const lowerName = perspectiveName.toLowerCase();
        if (builtInPerspectives[lowerName]) {
          win.perspective = builtInPerspectives[lowerName];
        } else {
          const customPerspective = Perspective.Custom.byName(perspectiveName);
          if (customPerspective) {
            win.perspective = customPerspective;
          } else {
            throw new Error("Perspective not found: " + perspectiveName);
          }
        }

        const content = win.content;
        if (!content) {
          throw new Error("No content available in window");
        }

        const tasks = [];
        content.rootNode.apply(node => {
          const obj = node.object;
          if (obj instanceof Task) {
            tasks.push(serializeTask(obj));
          }
        });

        return JSON.stringify(tasks);
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript), 60000);
    return JSON.parse(output);
  }

  async listTags(options: TagListOptions = {}): Promise<Tag[]> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const results = [];
        const now = new Date();
        const activeOnly = ${!!options.activeOnly};

        for (const tag of flattenedTags) {
          const serialized = serializeTag(tag, activeOnly);
          results.push(serialized);
        }

        ${
          options.unusedDays
            ? `
          const cutoffDate = new Date(now.getTime() - (${options.unusedDays} * 24 * 60 * 60 * 1000));
          const filtered = results.filter(tag => {
            if (!tag.lastActivity) return true;
            return new Date(tag.lastActivity) < cutoffDate;
          });
          return JSON.stringify(filtered);
        `
            : 'return JSON.stringify(results);'
        }
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    const tags = JSON.parse(output);

    return this.sortTags(tags, options.sortBy);
  }

  private sortTags(tags: Tag[], sortBy: string = 'name'): Tag[] {
    const sortFns: Record<string, (a: Tag, b: Tag) => number> = {
      usage: (a, b) => b.taskCount - a.taskCount,
      activity: (a, b) => {
        if (!a.lastActivity && !b.lastActivity) return 0;
        if (!a.lastActivity) return 1;
        if (!b.lastActivity) return -1;
        return new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime();
      },
      name: (a, b) => a.name.localeCompare(b.name),
    };

    return tags.sort(sortFns[sortBy] || sortFns.name);
  }

  async getTagStats(): Promise<TagStats> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const allTags = [];
        for (const tag of flattenedTags) {
          allTags.push(serializeTag(tag));
        }

        const activeTags = allTags.filter(t => t.active);
        const tagsWithTasks = allTags.filter(t => t.taskCount > 0);
        const unusedTags = allTags.filter(t => t.taskCount === 0);

        const totalTasks = tagsWithTasks.reduce((sum, t) => sum + t.taskCount, 0);
        const avgTasksPerTag = computeAverage(totalTasks, tagsWithTasks.length);

        const mostUsedTags = computeTopItems(allTags, 'taskCount');
        const leastUsedTags = computeTopItems(
          tagsWithTasks.map(t => ({ ...t, taskCount: -t.taskCount })),
          'taskCount'
        ).map(t => ({ name: t.name, taskCount: -t.taskCount }));

        const now = new Date();
        const thirtyDaysAgo = new Date(now.getTime() - (30 * 24 * 60 * 60 * 1000));
        const staleTags = allTags
          .filter(t => t.lastActivity && new Date(t.lastActivity) < thirtyDaysAgo)
          .map(t => ({
            name: t.name,
            daysSinceActivity: Math.floor((now - new Date(t.lastActivity)) / (24 * 60 * 60 * 1000))
          }))
          .sort((a, b) => b.daysSinceActivity - a.daysSinceActivity);

        return JSON.stringify({
          totalTags: allTags.length,
          activeTags: activeTags.length,
          tagsWithTasks: tagsWithTasks.length,
          unusedTags: unusedTags.length,
          avgTasksPerTag,
          mostUsedTags,
          leastUsedTags,
          staleTags
        });
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async createTag(options: CreateTagOptions): Promise<Tag> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        ${
          options.parent
            ? `const parentTag = findTag("${this.escapeString(options.parent)}");
             const tag = new Tag("${this.escapeString(options.name)}", parentTag);`
            : `const tag = new Tag("${this.escapeString(options.name)}", tags.beginning);`
        }

        ${options.status ? `tag.status = stringToTagStatus("${options.status}");` : ''}

        return JSON.stringify(serializeTag(tag));
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async getTag(idOrName: string): Promise<Tag> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const tag = findTag("${this.escapeString(idOrName)}");
        return JSON.stringify(serializeTag(tag));
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async updateTag(idOrName: string, options: UpdateTagOptions): Promise<Tag> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const tag = findTag("${this.escapeString(idOrName)}");
        ${this.buildTagUpdates(options)}
        return JSON.stringify(serializeTag(tag));
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async deleteTag(idOrName: string): Promise<void> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        deleteObject(findTag("${this.escapeString(idOrName)}"));
      })();
    `;

    await this.executeJXA(this.wrapOmniScript(omniScript));
  }

  async getTaskStats(): Promise<TaskStats> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const allTasks = Array.from(flattenedTasks);
        const now = new Date();

        const activeTasks = allTasks.filter(t => !t.completed && t.effectiveActive);
        const completedTasks = allTasks.filter(t => t.completed);
        const flaggedTasks = activeTasks.filter(t => t.flagged);
        const overdueActiveTasks = activeTasks.filter(t => t.dueDate && t.dueDate < now);

        const tasksWithEstimates = allTasks.filter(t => t.estimatedMinutes && t.estimatedMinutes > 0);
        const totalEstimatedMinutes = tasksWithEstimates.reduce((sum, t) => sum + (t.estimatedMinutes || 0), 0);
        const avgEstimatedMinutes = tasksWithEstimates.length > 0
          ? Math.round(totalEstimatedMinutes / tasksWithEstimates.length)
          : null;

        const totalNonDropped = allTasks.filter(t => t.effectiveActive || t.completed).length;
        const completionRate = totalNonDropped > 0
          ? Math.round((completedTasks.length / totalNonDropped) * 100)
          : 0;

        const projectCounts = {};
        for (const task of allTasks) {
          if (!task.effectiveActive && !task.completed) continue;
          const projectName = task.containingProject ? task.containingProject.name : 'Inbox';
          projectCounts[projectName] = (projectCounts[projectName] || 0) + 1;
        }
        const tasksByProject = computeTopItems(
          Object.entries(projectCounts).map(([name, count]) => ({ name, taskCount: count })),
          'taskCount'
        );

        const tagCounts = {};
        for (const task of allTasks) {
          if (!task.effectiveActive && !task.completed) continue;
          for (const tag of task.tags) {
            tagCounts[tag.name] = (tagCounts[tag.name] || 0) + 1;
          }
        }
        const tasksByTag = computeTopItems(
          Object.entries(tagCounts).map(([name, count]) => ({ name, taskCount: count })),
          'taskCount'
        );

        return JSON.stringify({
          totalTasks: allTasks.length,
          activeTasks: activeTasks.length,
          completedTasks: completedTasks.length,
          flaggedTasks: flaggedTasks.length,
          overdueActiveTasks: overdueActiveTasks.length,
          avgEstimatedMinutes,
          tasksWithEstimates: tasksWithEstimates.length,
          completionRate,
          tasksByProject,
          tasksByTag
        });
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async getProjectStats(): Promise<ProjectStats> {
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const allProjects = Array.from(flattenedProjects);

        function isProjectEffectivelyActive(p) {
          if (p.status === Project.Status.Dropped || p.status === Project.Status.Done) return false;
          if (p.parentFolder && !p.parentFolder.effectiveActive) return false;
          return true;
        }

        const effectivelyActiveProjects = allProjects.filter(isProjectEffectivelyActive);
        const activeProjects = effectivelyActiveProjects.filter(p => p.status === Project.Status.Active);
        const onHoldProjects = effectivelyActiveProjects.filter(p => p.status === Project.Status.OnHold);
        const droppedProjects = allProjects.filter(p => p.status === Project.Status.Dropped);
        const doneProjects = allProjects.filter(p => p.status === Project.Status.Done);
        const sequentialProjects = effectivelyActiveProjects.filter(p => p.sequential);
        const parallelProjects = effectivelyActiveProjects.filter(p => !p.sequential);

        const totalTasks = effectivelyActiveProjects.reduce((sum, p) => sum + p.flattenedTasks.length, 0);
        const totalRemaining = effectivelyActiveProjects.reduce((sum, p) => {
          return sum + p.flattenedTasks.filter(t => !t.completed).length;
        }, 0);

        const avgTasksPerProject = computeAverage(totalTasks, effectivelyActiveProjects.length);
        const avgRemainingPerProject = computeAverage(totalRemaining, effectivelyActiveProjects.length);

        const completionRates = effectivelyActiveProjects
          .filter(p => p.flattenedTasks.length > 0)
          .map(p => {
            const total = p.flattenedTasks.length;
            const completed = p.flattenedTasks.filter(t => t.completed).length;
            return (completed / total) * 100;
          });

        const avgCompletionRate = completionRates.length > 0
          ? Math.round(completionRates.reduce((sum, rate) => sum + rate, 0) / completionRates.length)
          : 0;

        const projectsWithMostTasks = computeTopItems(
          effectivelyActiveProjects.map(p => ({ name: p.name, taskCount: p.flattenedTasks.length })),
          'taskCount'
        );

        const projectsWithMostRemaining = computeTopItems(
          effectivelyActiveProjects
            .map(p => ({ name: p.name, remainingCount: p.flattenedTasks.filter(t => !t.completed).length }))
            .filter(p => p.remainingCount > 0),
          'remainingCount'
        );

        return JSON.stringify({
          totalProjects: allProjects.length,
          activeProjects: activeProjects.length,
          onHoldProjects: onHoldProjects.length,
          droppedProjects: droppedProjects.length,
          doneProjects: doneProjects.length,
          sequentialProjects: sequentialProjects.length,
          parallelProjects: parallelProjects.length,
          avgTasksPerProject,
          avgRemainingPerProject,
          avgCompletionRate,
          projectsWithMostTasks,
          projectsWithMostRemaining
        });
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async listFolders(filters: FolderFilters = {}): Promise<Folder[]> {
    const includeDropped = filters.includeDropped ?? false;
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const includeDropped = ${includeDropped};
        const results = [];
        for (const folder of folders) {
          if (!includeDropped && !folder.effectiveActive) continue;
          results.push(serializeFolder(folder, includeDropped));
        }
        return JSON.stringify(results);
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }

  async getFolder(idOrName: string, filters: FolderFilters = {}): Promise<Folder> {
    const includeDropped = filters.includeDropped ?? false;
    const omniScript = `
      ${this.OMNI_HELPERS}
      (() => {
        const includeDropped = ${includeDropped};

        function findFolder(idOrName) {
          for (const folder of flattenedFolders) {
            if (folder.id.primaryKey === idOrName || folder.name === idOrName) {
              return folder;
            }
          }
          throw new Error("Folder not found: " + idOrName);
        }

        const folder = findFolder("${this.escapeString(idOrName)}");
        return JSON.stringify(serializeFolder(folder, includeDropped));
      })();
    `;

    const output = await this.executeJXA(this.wrapOmniScript(omniScript));
    return JSON.parse(output);
  }
}

function decodePlist(base64: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = execFile('plutil', ['-convert', 'json', '-o', '-', '-'], (err, stdout) => {
      if (err) reject(err);
      else {
        try {
          resolve(JSON.parse(stdout));
        } catch (e) {
          reject(e);
        }
      }
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(Buffer.from(base64, 'base64'));
  });
}

/** The active view mode's grouping and sort from a perspective's viewState. */
function layoutOf(info: Record<string, unknown> | null): PerspectiveLayout | null {
  const vs = info?.viewState as
    | { viewMode?: string; viewModeState?: Record<string, { collation?: string; sort?: string }> }
    | undefined;
  if (!vs?.viewMode) return null;
  const mode = vs.viewModeState?.[vs.viewMode] ?? {};
  return { viewMode: vs.viewMode, collation: mode.collation ?? null, sort: mode.sort ?? null };
}
