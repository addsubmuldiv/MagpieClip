import type {Settings,Provider} from "./types";
export function taskProvider(settings:Settings,task:string):Provider|undefined;
export function changedRecipients(previous:Settings|null,next:Settings):("organize"|"research")[];
