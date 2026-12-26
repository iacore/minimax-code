export interface PreparedEditArguments {
  path: string;
  edits: { oldText: string; newText: string }[];
}

export declare function prepareEditArguments(args: unknown): PreparedEditArguments;
