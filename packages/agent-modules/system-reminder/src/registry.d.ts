import type { AgentFrameworkType, ReminderProviderFn } from './types.js';

export interface NamedProvider {
  name: string;
  fn: ReminderProviderFn;
  critical: boolean;
}

export declare class SystemReminderRegistry {
  /** Append a provider that runs for ALL framework types. */
  append(name: string, provider: ReminderProviderFn): this;
  /** Append a default provider that still runs when full SR is disabled for a model. */
  appendCritical(name: string, provider: ReminderProviderFn): this;
  /** Append a provider that runs ONLY for a specific framework type. */
  appendFor(frameworkType: AgentFrameworkType, name: string, provider: ReminderProviderFn): this;
  /** Append a framework-specific provider that still runs when full SR is disabled. */
  appendCriticalFor(frameworkType: AgentFrameworkType, name: string, provider: ReminderProviderFn): this;
  /**
   * Resolve the full provider chain for a given framework type.
   * Returns default providers followed by any framework-specific providers.
   */
  resolve(frameworkType: AgentFrameworkType): NamedProvider[];
  /** Resolve only critical providers, preserving the normal provider order. */
  resolveCritical(frameworkType: AgentFrameworkType): NamedProvider[];
}
