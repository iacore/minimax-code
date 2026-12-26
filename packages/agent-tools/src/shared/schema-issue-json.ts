import { SchemaIssue } from 'effect';

/**
 * Projects an Effect Schema issue tree into plain JSON-compatible objects
 * (Object.prototype / Array) for `ToolResult.details`.
 *
 * `ToolResult.details` crosses same-turn compaction, where semantic identity
 * values must contain only plain objects and arrays. Each leaf becomes
 * `{ code, path, message }`; nested paths are accumulated from `Pointer`
 * nodes and custom filter issues keep the path they report.
 */
const formatIssue = SchemaIssue.makeFormatterDefault();

export function serializeSchemaIssues(
  issue: SchemaIssue.Issue,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  collectIssues(issue, [], out);
  return out;
}

function collectIssues(
  issue: SchemaIssue.Issue,
  path: ReadonlyArray<PropertyKey>,
  out: Array<Record<string, unknown>>,
): void {
  switch (issue._tag) {
    case 'Pointer':
      collectIssues(issue.issue, [...path, ...issue.path], out);
      return;
    case 'Composite':
      for (const child of issue.issues) collectIssues(child, path, out);
      return;
    case 'AnyOf':
      if (issue.issues.length > 0) {
        for (const child of issue.issues) collectIssues(child, path, out);
        return;
      }
      out.push({ code: 'invalid_union', path: [...path], message: formatIssue(issue) });
      return;
    case 'Encoding':
      collectIssues(issue.issue, path, out);
      return;
    case 'Filter': {
      const inner = issue.issue;
      // A custom filter reports its own paths through Pointer/Composite issues.
      if (inner._tag === 'Pointer' || inner._tag === 'Composite' || inner._tag === 'AnyOf') {
        collectIssues(inner, path, out);
        return;
      }
      out.push({ code: 'custom', path: [...path], message: formatIssue(issue) });
      return;
    }
    default:
      out.push({ code: leafCode(issue._tag), path: [...path], message: formatIssue(issue) });
  }
}

function leafCode(tag: SchemaIssue.Issue['_tag']): string {
  switch (tag) {
    case 'InvalidType':
      return 'invalid_type';
    case 'MissingKey':
      return 'missing_key';
    case 'UnexpectedKey':
      return 'unrecognized_keys';
    case 'Forbidden':
      return 'forbidden';
    case 'OneOf':
      return 'one_of';
    default:
      return 'invalid_value';
  }
}
