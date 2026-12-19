import {deviceStorage} from "../desktop/storage.js";
import {createDuplicateHints} from "../core/identity.js";
export {bodyKey,sourceKey} from "../core/identity.js";

async function digest(value) {
  if (!value) return "";
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

async function imageHash(image) {
  if (/^[a-f0-9]{64}\.(png|jpg)$/.test(image)) return image.split(".")[0];
  if (!/^data:image\/(png|jpeg);base64,/.test(image)) return digest(image);
  const binary = atob(image.slice(image.indexOf(",")+1));
  const bytes = new Uint8Array(binary.length);
  for (let i=0;i<bytes.length;i++) bytes[i]=binary.charCodeAt(i);
  const hash = await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,"0")).join("");
}

export const {cacheIdentities,checkIdentity}=createDuplicateHints({
  storage:deviceStorage,digest,imageHash,
});
