import {fileURLToPath} from 'node:url';
export const componentRoot=fileURLToPath(new URL('../',import.meta.url));
export const buildFile=new URL('../build/contracts.json',import.meta.url);
