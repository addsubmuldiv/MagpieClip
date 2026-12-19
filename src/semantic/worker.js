import {createEngine} from "./engine.js";
import {loadEncoder} from "./vectors.js";

let receive;
self.onmessage=async({data})=>{
  try{
    if(data.type==="init"){
      receive=createEngine(loadEncoder(new Uint8Array(data.model)),value=>self.postMessage(value));
    }else await receive(data);
  }catch{
    self.postMessage({type:"error",revision:data.revision});
  }
};
self.postMessage({type:"started"});
