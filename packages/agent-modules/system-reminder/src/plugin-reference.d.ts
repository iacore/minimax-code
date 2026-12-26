export interface EffectivePluginToolGroup {
  readonly source: string;
  readonly tools: readonly string[];
  /** Deferred tools must be discovered before they can be invoked. */
  readonly access?: 'direct' | 'tool_search';
}

export interface EffectivePluginCapabilityInventory {
  readonly name: string;
  /** Human-facing manifest name; `name` stays the machine identifier. */
  readonly displayName?: string;
  readonly pluginId?: string;
  /** Manifest declarations, not a live connection or authorization claim. */
  readonly appCliProviders?: readonly string[];
  readonly appTools: readonly EffectivePluginToolGroup[];
  readonly mcpTools: readonly EffectivePluginToolGroup[];
  readonly skills: readonly string[];
  /** Native host tools present in the final executable catalog. */
  readonly hostTools?: readonly EffectivePluginToolGroup[];
}

/**
 * Resolve canonical `@Plugin` references against the enabled capability
 * inventory for this turn. References must be whitespace-delimited so email
 * addresses, prefixes, and punctuation-attached plain text are not treated as
 * an explicit Plugin selection.
 */
export declare function detectPluginReferencesForMessages<T extends EffectivePluginCapabilityInventory>(
  messages: readonly { content?: string }[],
  fallbackText: string,
  plugins: readonly T[] | undefined,
): T[];

export interface PluginReferenceReminderOptions {
  /**
   * This Turn runs with PTC (programmatic tool calling). Tool Search results
   * are then called inside run_code and no name-routed mcp_invoke exists, so
   * the reminder names the run_code call form, worded like the PTC Tool Search
   * hint. Without PTC the text is unchanged.
   */
  readonly ptc?: boolean;
  /**
   * Subset of `unavailablePluginIds`: Plugins whose capability is a host capability (Computer
   * Use) that this Session has not enabled. Their Skill may still be readable, but nothing it
   * describes can run, so the line says how the user enables it instead of the generic text.
   */
  readonly hostCapabilityUnavailablePluginIds?: readonly string[];
  /**
   * Subset of `hostCapabilityUnavailablePluginIds`: this Session cannot run the capability itself,
   * but the user's message this turn authorized handing it to a task this Session dispatches (a
   * coordinator such as Bunny). The line then says so instead of telling the user it is unavailable.
   */
  readonly hostCapabilityDelegablePluginIds?: readonly string[];
}

/** Render one self-contained reminder for every Plugin selected in this turn. */
export declare function buildPluginReferenceReminder(
  plugins: readonly EffectivePluginCapabilityInventory[],
  unavailablePluginIds?: readonly string[],
  options?: PluginReferenceReminderOptions,
): string | undefined;
