import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("fcg", {
  invoke: (method: string, params?: unknown) => ipcRenderer.invoke("fcg", method, params)
});
