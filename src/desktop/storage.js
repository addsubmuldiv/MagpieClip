import {createLibraryPreferences} from "../core/library-preferences.js";

// 直到实际读写时才访问 WebView 的设备存储，避免隐私模式在模块加载时中断界面。
export const deviceStorage=()=>localStorage;
export const deviceStore={
  getItem:key=>deviceStorage().getItem(key),
  setItem:(key,value)=>deviceStorage().setItem(key,value),
  removeItem:key=>deviceStorage().removeItem(key),
  key:index=>deviceStorage().key(index),
  get length(){return deviceStorage().length;}
};
export const preferences=createLibraryPreferences(deviceStorage);
