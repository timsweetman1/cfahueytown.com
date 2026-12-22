import {createHash} from 'node:crypto';
export const digest=value=>createHash('sha256').update(value).digest('hex');
export const normalize=value=>typeof value==='string'?value.trim().toLowerCase():'';
export function requireValue(value,status,message){if(!value){const err=new Error(message);err.status=status;throw err}}
export const validUuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
// The reason a person types for an access or identity change. It is shown back
// to staff, so it is plain text only.
export function reasonText(value){
  const text=typeof value==='string'?value.trim():'';
  requireValue(text.length>=1&&text.length<=500&&!/[\p{Cc}\p{Cf}]/u.test(text),400,'Add a short reason of up to 500 characters.');
  return text;
}
