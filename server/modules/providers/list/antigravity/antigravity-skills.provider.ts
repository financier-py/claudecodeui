import os from 'node:os';
import path from 'node:path';

import { runAntigravityCommand } from '@/modules/providers/list/antigravity/antigravity-cli.js';
import { SkillsProvider } from '@/modules/providers/shared/skills/skills.provider.js';
import type { ProviderSkill, ProviderSkillListOptions, ProviderSkillSource } from '@/shared/types.js';
import { getAntigravityDataDir, readObjectRecord, readOptionalString } from '@/shared/index.js';

const PLUGIN_LIST_TIMEOUT_MS = 5000;

/** Commands agy 1.6.1 handles itself; replaced by the list a live ACP session reports. */
let builtInCommands: Array<{ name: string; description: string }> = [
  { name: 'goal', description: 'Run until the specified goal is completely finished.' },
  { name: 'compact', description: 'Compact the conversation now (summarize history to free up the context window).' },
  { name: 'plan', description: 'Plan carefully before executing a task.' },
  { name: 'grill-me', description: 'Interview me to align on a plan.' },
  { name: 'schedule', description: 'Run an instruction on a recurring schedule or as a one-time timer.' },
  { name: 'browser', description: 'Invoke a browser agent for web tasks.' },
  { name: 'learn', description: 'Reflect on recent successes or corrections to capture reusable skills or rules.' },
  { name: 'teamwork', description: 'Invoke a team of agents to autonomously tackle large projects.' },
  { name: 'boost', description: 'Invoke the Boost multi-agent orchestrator for complex tasks.' },
  { name: 'swarm', description: '(Preview & Quota Heavy) Run a swarm: several agents working in parallel on one task.' },
  { name: 'usage', description: 'Show session token usage and account quota' },
];

/**
 * Used by the Antigravity ACP turn to keep the composer's command menu in step
 * with the commands the installed CLI announces (`available_commands_update`).
 */
export function rememberAntigravityCommands(commands: unknown): void {
  if (!Array.isArray(commands)) return;
  const listed = commands.flatMap((entry) => {
    const command = readObjectRecord(entry);
    const name = readOptionalString(command?.name);
    return name ? [{ name, description: readOptionalString(command?.description) ?? '' }] : [];
  });
  if (listed.length) builtInCommands = listed;
}

/** Used by AntigravityProvider to tell the shared skill service where Antigravity looks for skills. */
export class AntigravitySkillsProvider extends SkillsProvider {
  constructor() {
    super('antigravity');
  }

  /**
   * Skills on disk, then the commands agy runs itself (`/goal`, `/compact`, …).
   * Both go to agy as typed text; a skill on disk wins a name both share.
   */
  async listSkills(options?: ProviderSkillListOptions): Promise<ProviderSkill[]> {
    const skills = await super.listSkills(options);
    const taken = new Set(skills.map((skill) => skill.command));
    return [...skills, ...builtInCommands.flatMap(({ name, description }) => taken.has(`/${name}`) ? [] : [{
      provider: 'antigravity' as const, name, description, command: `/${name}`, scope: 'system' as const, sourcePath: 'agy built-in command',
    }])];
  }

  /** Returns the skill folders of enabled plugins, the workspace and the user. */
  protected async getSkillSources(workspacePath: string): Promise<ProviderSkillSource[]> {
    const userSkillDirs = [
      path.join(os.homedir(), '.gemini', 'config', 'skills'),
      path.join(os.homedir(), '.gemini', 'skills'),
      path.join(getAntigravityDataDir(), 'skills'),
    ];
    return [
      ...await this.listPluginSources(workspacePath),
      { scope: 'project', rootDir: path.join(workspacePath, '.agents', 'skills'), commandPrefix: '/' },
      ...userSkillDirs.map((rootDir) => ({ scope: 'user' as const, rootDir, commandPrefix: '/' as const })),
    ];
  }

  /** Returns the user-level root used by global skill installation. */
  protected async getGlobalSkillSource(): Promise<ProviderSkillSource> {
    return { scope: 'user', rootDir: path.join(getAntigravityDataDir(), 'skills'), commandPrefix: '/' };
  }

  /**
   * Asks the CLI which plugins are enabled: a plugin's folder stays behind when
   * it is switched off. A CLI that does not know the command, or answers with
   * something else, simply adds no plugin skills.
   */
  private async listPluginSources(workspacePath: string): Promise<ProviderSkillSource[]> {
    const { exitCode, stdout } = await runAntigravityCommand(['plugin', 'list', '--json'], {
      timeoutMs: PLUGIN_LIST_TIMEOUT_MS,
      cwd: workspacePath,
    });
    let plugins: unknown;
    try {
      plugins = exitCode === 0 ? JSON.parse(stdout) : [];
    } catch {
      return [];
    }
    return (Array.isArray(plugins) ? plugins : []).flatMap((entry): ProviderSkillSource[] => {
      const plugin = readObjectRecord(entry);
      const pluginDir = readOptionalString(plugin?.path);
      const name = readOptionalString(plugin?.name);
      if (plugin?.enabled !== true || !name || !pluginDir || !path.isAbsolute(pluginDir)) {
        return [];
      }
      return [{
        scope: 'plugin',
        rootDir: path.join(pluginDir, 'skills'),
        commandPrefix: '/',
        recursive: true,
        pluginName: name,
        pluginId: name,
      }];
    });
  }
}
