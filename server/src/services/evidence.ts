/**
 * Bagsight — Evidence Packet & Strict Citation Validator
 *
 * Every factual claim presented in "Why did this token move?", Morning/Evening Briefs,
 * and the AI Intelligence Agent MUST trace back to an `EvidenceItem` retrieved from
 * verified CoinGecko endpoints.
 */

export interface EvidenceItem {
  /** Deterministic evidence identifier, e.g. `EV-POOL-1`, `EV-NEWS-2`. */
  id: string;
  /** CoinGecko endpoint or internal calculator built on CoinGecko response. */
  source: string;
  /** Wallet address, token mint, symbol, or 'global_market'. */
  subject: string;
  /** ISO-8601 timestamp when upstream data was fetched. */
  retrievedAt: string;
  /** Metric name. */
  metric: string;
  /** Exact observed value (human-readable with units). */
  observedValue: string;
  /** Raw numeric/structured value for programmatic checks. */
  rawValue?: number | string | boolean | null;
  /** Historical or comparative context where available. */
  context?: string;
  /** Verifiable source path or external article URL. */
  sourceRef: string;
}

export interface EvidencePacket {
  packetId: string;
  subjectType: 'wallet' | 'token' | 'brief' | 'agent';
  subjectId: string;
  generatedAt: string;
  items: EvidenceItem[];
}

export interface CitedStatement {
  text: string;
  evidenceIds: string[];
  category?: string;
}

export interface CitationValidationResult {
  valid: boolean;
  /** Sanitized statements whose evidenceIds are 100% present in the packet and correlation-safe. */
  acceptedStatements: CitedStatement[];
  /** Citation IDs referenced by the model/caller that do NOT exist in the packet. */
  rejectedCitationIds: string[];
  /** Statements dropped because they made factual claims with zero valid evidence IDs. */
  rejectedUncitedStatements: string[];
  /** Count of causal overreach phrases rewritten to correlation-safe wording. */
  causalRewritesCount: number;
  /** Unique valid evidence IDs actually cited. */
  usedEvidenceIds: string[];
}

const CITATION_REGEX = /\[(EV-[A-Z0-9_-]+)\]/g;

const CAUSAL_OVERREACH_RULES: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /\bwas directly caused by\b/gi, replacement: 'coincided with' },
  { pattern: /\bwas caused by\b/gi, replacement: 'coincided with' },
  { pattern: /\bcaused the price to\b/gi, replacement: 'coincided with the price moving to' },
  { pattern: /\bproves that\b/gi, replacement: 'available evidence suggests that' },
  { pattern: /\bdefinitely drove\b/gi, replacement: 'may be associated with' },
  { pattern: /\bguaranteed to\b/gi, replacement: 'estimated to' },
];

export function sanitizeCausalLanguage(text: string): { sanitized: string; rewrites: number } {
  let out = text;
  let rewrites = 0;
  for (const rule of CAUSAL_OVERREACH_RULES) {
    if (rule.pattern.test(out)) {
      rewrites++;
      out = out.replace(rule.pattern, rule.replacement);
    }
  }
  return { sanitized: out, rewrites };
}

/**
 * Extracts `[EV-...]` tags from free-form cited prose, splits into claim paragraphs/sentences,
 * validates every ID against `packet.items`, strips invalid citations, and rejects uncited
 * factual assertions.
 */
export function validateCitedProse(rawText: string, packet: EvidencePacket): CitationValidationResult & { cleanedText: string } {
  const validSet = new Set(packet.items.map((i) => i.id));
  const rejectedCitationIds = new Set<string>();
  const rejectedUncitedStatements: string[] = [];
  const acceptedStatements: CitedStatement[] = [];
  const usedIds = new Set<string>();
  let causalRewritesCount = 0;

  // Split by bullet lines or sentences while keeping `[EV-...]` attached
  const blocks = rawText
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const cleanedLines: string[] = [];

  for (const block of blocks) {
    // Allow short structural headings or explicit insufficiency disclaimers without citations
    const isHeading = /^#{1,4}\s+/.test(block) && block.length < 90 && !/\d/.test(block);
    const isInsufficiencyNote =
      /\b(insufficient (evidence|data)|not available in the retrieved evidence|cannot verify|no supporting evidence)\b/i.test(
        block,
      );

    const matches = [...block.matchAll(CITATION_REGEX)].map((m) => m[1]!);
    const validForBlock: string[] = [];

    for (const id of matches) {
      if (validSet.has(id)) {
        if (!validForBlock.includes(id)) validForBlock.push(id);
      } else {
        rejectedCitationIds.add(id);
      }
    }

    if (validForBlock.length === 0) {
      if (isHeading || isInsufficiencyNote) {
        cleanedLines.push(block.replace(CITATION_REGEX, '').trim());
        continue;
      }
      rejectedUncitedStatements.push(block);
      continue;
    }

    // Strip any hallucinated `[EV-...]` tags from the text while preserving valid ones
    const strippedInvalid = block.replace(CITATION_REGEX, (full, id: string) => (validSet.has(id) ? full : ''));
    const { sanitized, rewrites } = sanitizeCausalLanguage(strippedInvalid);
    causalRewritesCount += rewrites;

    for (const id of validForBlock) usedIds.add(id);
    acceptedStatements.push({
      text: sanitized.replace(/\s{2,}/g, ' ').trim(),
      evidenceIds: validForBlock,
    });
    cleanedLines.push(sanitized.replace(/\s{2,}/g, ' ').trim());
  }

  return {
    valid: acceptedStatements.length > 0 && rejectedCitationIds.size === 0 && rejectedUncitedStatements.length === 0,
    acceptedStatements,
    rejectedCitationIds: [...rejectedCitationIds],
    rejectedUncitedStatements,
    causalRewritesCount,
    usedEvidenceIds: [...usedIds],
    cleanedText: cleanedLines.join('\n\n'),
  };
}

/**
 * Validates structured `CitedStatement[]` objects (used by "Why did this token move?" and Briefs).
 */
export function validateStructuredStatements(
  statements: CitedStatement[],
  packet: EvidencePacket,
): CitationValidationResult {
  const validSet = new Set(packet.items.map((i) => i.id));
  const rejectedCitationIds = new Set<string>();
  const rejectedUncitedStatements: string[] = [];
  const acceptedStatements: CitedStatement[] = [];
  const usedIds = new Set<string>();
  let causalRewritesCount = 0;

  for (const st of statements) {
    const validIds: string[] = [];
    for (const id of st.evidenceIds ?? []) {
      if (validSet.has(id)) {
        if (!validIds.includes(id)) validIds.push(id);
      } else {
        rejectedCitationIds.add(id);
      }
    }
    if (validIds.length === 0) {
      rejectedUncitedStatements.push(st.text);
      continue;
    }
    const { sanitized, rewrites } = sanitizeCausalLanguage(st.text);
    causalRewritesCount += rewrites;
    for (const id of validIds) usedIds.add(id);
    acceptedStatements.push({
      text: sanitized,
      evidenceIds: validIds,
      category: st.category,
    });
  }

  return {
    valid: acceptedStatements.length > 0 && rejectedCitationIds.size === 0 && rejectedUncitedStatements.length === 0,
    acceptedStatements,
    rejectedCitationIds: [...rejectedCitationIds],
    rejectedUncitedStatements,
    causalRewritesCount,
    usedEvidenceIds: [...usedIds],
  };
}
