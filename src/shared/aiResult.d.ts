export function parseAiJson(raw:string,kind:"object"):Record<string,unknown>;
export function parseAiJson(raw:string,kind?:"array"):unknown[];
export function aiFailure(error:unknown):{code:string;message:string;action:"none"|"settings"|"retry"|"refresh"|"review"};
