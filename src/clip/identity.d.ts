type Note = {source: string; body: string; image?: string; images?: string[]};
export function checkIdentity(note: Note, remember?: boolean): Promise<string>;
export function sourceKey(text: string): string;
export function bodyKey(text: string): string;
export function cacheIdentities(notes: Note[]): Promise<void>;
