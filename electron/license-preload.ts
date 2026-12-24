import {contextBridge,ipcRenderer} from 'electron';
contextBridge.exposeInMainWorld('artisysLicense',{
  activate:(email:string,code:string)=>ipcRenderer.invoke('license:activate',{email,code})
});
