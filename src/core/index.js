// 无界面的宿主入口。具体存储、授权、模型传输和事件分发均由宿主注入。
export {createLibrary} from "./library.js";
export {searchNotes,semanticSearch,savedQuery,splitQuery} from "./search.js";
export {createSync} from "./sync.js";
export {createResearchStorage} from "./research-storage.js";
export {createJobs} from "./jobs.js";
export {createClient} from "../semantic/client.js";
export {requestAI} from "../shared/aiRequest.js";
export {prepareQuestion,locateCitation} from "../library/research-conversation.js";
export {createResearchSession,createSessionBook} from "../library/research-session.js";
export {feedStore,eventsFor} from "../library/feed-store.js";
export {digestModel,digestDiff} from "../library/research-digest.js";
export {reportMarkdown,reportStatus} from "../library/research-report.js";
