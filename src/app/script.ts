/** Small reading of Cypher text, for the inspect drawer. It is not a parser. */

/** Calls `visit` for every part of the text: code, a quoted string, or a comment. */
function scan(text: string, visit: (part: string, type: 'code' | 'quoted' | 'comment') => void): void {
  const pattern = /'(?:\\[\s\S]|[^'\\])*'?|"(?:\\[\s\S]|[^"\\])*"?|`[^`]*`?|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > at) visit(text.slice(at, match.index), 'code');
    visit(match[0], match[0].startsWith('/') ? 'comment' : 'quoted');
    at = match.index + match[0].length;
  }
  if (at < text.length) visit(text.slice(at), 'code');
}

/** The statements of a script, in order. Pieces with only comments are dropped, as the engine does. */
export function splitStatements(script: string): string[] {
  const statements: string[] = [];
  let current = '';
  let hasCode = false;
  const end = () => {
    if (hasCode) statements.push(current.trim());
    current = '';
    hasCode = false;
  };
  scan(script, (part, type) => {
    if (type === 'code') {
      part.split(';').forEach((piece, i) => {
        if (i > 0) end();
        current += piece;
        if (piece.trim() !== '') hasCode = true;
      });
    } else {
      current += part;
      if (type === 'quoted') hasCode = true;
    }
  });
  end();
  return statements;
}

const code = (text: string): string => {
  let out = '';
  scan(text, (part, type) => (out += type === 'code' ? part : ' '));
  return out;
};

const READS = /^\s*(MATCH|OPTIONAL|UNWIND|RETURN|WITH)\b/i;
const WRITES = /\b(CREATE|INSERT|MERGE|DELETE|DETACH|SET|REMOVE|DROP|CALL|LOAD|FOREACH)\b/i;

/**
 * PROFILE runs the statement, so it is offered only for one that cannot write.
 * Doubt counts as a write.
 */
export function canWrite(statement: string): boolean {
  const text = code(statement);
  return !READS.test(text) || WRITES.test(text);
}

/** True when the statement already asks for a plan. */
export const hasPlanPrefix = (statement: string): boolean => /^\s*(EXPLAIN|PROFILE)\b/i.test(code(statement));
