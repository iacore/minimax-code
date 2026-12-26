import type { Static, TArray, TBoolean, TNumber, TOptional, TObject, TString } from '@sinclair/typebox';

import type { PreparedEditArguments } from './edit-prepare-arguments.js';

export declare const ReadToolDef: {
  readonly name: 'read';
  readonly executionMode: 'parallel';
  readonly description: string;
  readonly schema: TObject<{
    path: TString;
    offset: TOptional<TNumber>;
    limit: TOptional<TNumber>;
  }>;
};
export type ReadToolInput = Static<typeof ReadToolDef.schema>;

export declare const WriteToolDef: {
  readonly name: 'write';
  readonly executionMode: 'sequential';
  readonly description: string;
  readonly schema: TObject<{ path: TString; content: TString }>;
};
export type WriteToolInput = Static<typeof WriteToolDef.schema>;

export declare const EditToolDef: {
  readonly name: 'edit';
  readonly executionMode: 'sequential';
  readonly description: string;
  readonly schema: TObject<{
    path: TString;
    edits: TArray<TObject<{ oldText: TString; newText: TString }>>;
  }>;
  readonly prepareArguments: (args: unknown) => PreparedEditArguments;
};
export type EditToolInput = Static<typeof EditToolDef.schema>;

export declare const BashToolDef: {
  readonly name: 'bash';
  readonly executionMode: 'sequential';
  readonly description: string;
  readonly schema: TObject<{ command: TString; timeout: TOptional<TNumber> }>;
};
export type BashToolInput = Static<typeof BashToolDef.schema>;

export declare const GrepToolDef: {
  readonly name: 'grep';
  readonly executionMode: 'parallel';
  readonly description: string;
  readonly schema: TObject<{
    pattern: TString;
    path: TOptional<TString>;
    glob: TOptional<TString>;
    ignoreCase: TOptional<TBoolean>;
    literal: TOptional<TBoolean>;
    context: TOptional<TNumber>;
    limit: TOptional<TNumber>;
  }>;
};
export type GrepToolInput = Static<typeof GrepToolDef.schema>;

export declare const GlobToolDef: {
  readonly name: 'glob';
  readonly executionMode: 'parallel';
  readonly description: string;
  readonly schema: TObject<{
    pattern: TString;
    path: TOptional<TString>;
    limit: TOptional<TNumber>;
  }>;
};
export type GlobToolInput = Static<typeof GlobToolDef.schema>;

export declare const TodoWriteToolDef: {
  readonly name: 'todowrite';
  readonly executionMode: 'sequential';
  readonly description: string;
  readonly schema: TObject<{
    todos: TArray<TObject<{ content: TString; status: TString; priority: TString }>>;
  }>;
};
export type TodoWriteToolInput = Static<typeof TodoWriteToolDef.schema>;

export declare const TASK_TOOL_DESCRIPTION: string;

export declare const TaskToolDef: {
  readonly name: 'task';
  readonly executionMode: 'sequential';
  readonly description: string;
  readonly schema: TObject<{ description: TString; prompt: TString; subagent_type: TString }>;
};
export type TaskToolInput = Static<typeof TaskToolDef.schema>;
