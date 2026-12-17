import { parse } from 'csv-parse/browser/esm/sync';

export interface CharacterIssue {
  field: string;
  characters: string[];
}

const suspiciousCharacter = /['"\\\x00-\x08\x0B-\x0C\x0E-\x1F]/;

export function parseCsvRows(text: string): string[][] {
  return parse(text, {
    bom: true,
    skip_empty_lines: true,
    relax_column_count: true,
    relax_quotes: true,
  });
}

export function findCharacterIssues(row: Record<string, unknown>): CharacterIssue[] {
  const issues: CharacterIssue[] = [];
  for (const [field, value] of Object.entries(row)) {
    if (typeof value !== 'string' || !suspiciousCharacter.test(value)) continue;
    const characters = new Set<string>();
    for (const character of value) {
      if (!suspiciousCharacter.test(character)) continue;
      const code = character.codePointAt(0)!;
      characters.add(code < 32 ? `U+${code.toString(16).toUpperCase().padStart(4, '0')}` : character);
    }
    if (characters.size) issues.push({ field, characters: [...characters] });
  }
  return issues;
}
