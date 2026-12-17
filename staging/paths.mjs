import {relative,resolve,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';

export const checkout=fileURLToPath(new URL('../',import.meta.url));
// Staging data (the database, media, keys) always lives outside the checkout, so
// nothing it holds can be committed by accident.
export function requireOutsideCheckout(path,name){
  const full=resolve(path);
  const inside=relative(checkout,full);
  if(inside===''||(!inside.startsWith('..')&&!isAbsolute(inside))){
    const error=new Error(`${name} must be outside the repository checkout.`);
    error.code='ORIENTATION_ENVIRONMENT';
    throw error;
  }
  return full;
}
