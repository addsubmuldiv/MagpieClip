import {clipTransport} from "../desktop/ai";
import {requestAI} from "../shared/aiRequest.js";
import {metadataPrompt,parseMetadata} from "../shared/clipMetadata";
import {createOrganizer} from "../core/organize.js";

export const {suggest:suggestMetadata}=createOrganizer({
  send:options=>requestAI(options,clipTransport),metadataPrompt,parseMetadata,
});
