export * from '@bbmcp/contract';

export function toRefMap<T extends { ref: string }>(items: readonly T[]): Map<string, T> {
	return new Map(items.map((item) => [item.ref, item]));
}
