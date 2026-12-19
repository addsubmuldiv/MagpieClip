import {deviceStorage} from "../desktop/storage.js";
import {createPreferences} from "../core/preferences.js";
export {autoKey,organizeFields,restoredTemplate} from "../core/preferences.js";

export const {getOptions,saveOptions,automatic,setAutomatic,templates,updateTemplate}
  =createPreferences(deviceStorage);
