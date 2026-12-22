import {textDigest,save,modelFor} from "../desktop/capture.js";
export {textDigest};
import {deviceStorage} from "../desktop/storage.js";
import {autoKey} from "../shared/organizeOptions.js";
import {createPermissions} from "../core/permissions.js";
import {createCapture} from "../core/capture.js";
export {permissionsKey} from "../core/permissions.js";

const storage=deviceStorage;
export const {readPermissions,savePermissions,pauseDelivery,permissions}=createPermissions({storage,autoKey});

export const {prepareJob,saveCapture}=createCapture({storage,policy:permissions,textDigest,save,modelFor});
