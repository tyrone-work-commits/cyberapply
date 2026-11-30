/** Log only a classification, never database SQL, bindings or applicant values. */
export function storageFailureCode(error:unknown){
 let item=error;const messages:string[]=[];
 for(let depth=0;depth<3&&item&&typeof item==='object';depth++){const row=item as {message?:unknown;cause?:unknown};if(typeof row.message==='string')messages.push(row.message);item=row.cause;}
 const text=messages.join(' ');
 if(/SQLITE_BUSY|database (?:is )?locked|too many concurrent/i.test(text))return 'storage_busy';
 if(/SQLITE_FULL|(?:rows|read|write|storage|database).{0,40}(?:quota|limit exceeded)|exceeded.{0,30}(?:rows|read|write)/i.test(text))return 'storage_limit';
 if(/SQLITE_TOOBIG|(?:string|blob|row|value).{0,20}too (?:big|large)/i.test(text))return 'storage_row_limit';
 if(/D1_ERROR|SQLITE_CANTOPEN|database unavailable|network connection lost|fetch failed/i.test(text))return 'storage_unavailable';
 return 'unexpected_error';
}
