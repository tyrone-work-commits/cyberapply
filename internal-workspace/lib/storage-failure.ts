/** Log only a classification, never database SQL, bindings or applicant values. */
export function storageFailureCode(error:unknown){
 let item=error;const messages:string[]=[];
 for(let depth=0;depth<3&&item&&typeof item==='object';depth++){const row=item as {message?:unknown;cause?:unknown};if(typeof row.message==='string')messages.push(row.message);item=row.cause;}
 const text=messages.join(' ');
 if(/SQLITE_BUSY|database (?:is )?locked|too many concurrent|D1 DB is overloaded|requests queued for too long/i.test(text))return 'storage_busy';
 if(/SQLITE_FULL|daily row (?:read|write) limit|maximum account storage limit|Exceeded maximum DB size|(?:rows|read|write|storage|database).{0,40}(?:quota|limit exceeded)|exceeded.{0,30}(?:rows|read|write)/i.test(text))return 'storage_limit';
 if(/SQLITE_TOOBIG|(?:string|blob|row|value).{0,20}too (?:big|large)/i.test(text))return 'storage_row_limit';
 if(/D1_ERROR|SQLITE_CANTOPEN|database unavailable|network connection lost|fetch failed/i.test(text))return 'storage_unavailable';
 return 'unexpected_error';
}
/** Match documented transient D1 errors, never quota, SQL, schema or permission errors. */
export function storageReadRetryable(error:unknown){
 let item=error;
 for(let depth=0;depth<3&&item&&typeof item==='object';depth++){const row=item as {message?:unknown;cause?:unknown};if(typeof row.message==='string'&&/Network connection lost|fetch failed|storage caused object to be reset|reset because its code was updated|Replica disconnected from primary|transient issue on remote node|D1 DB is overloaded|SQLITE_BUSY|database (?:is )?locked/i.test(row.message))return true;item=row.cause;}
 return false;
}
/** Fixed engine keywords only: never emit the underlying message or SQL. */
export function storageFailureTags(error:unknown){
 const phrases=['no such table','no such column','too many sql variables','too many bound parameters','query too complex','response size','exceeded maximum','request too large','row too big','database is locked','database not found','execution timed out','query timeout','too many subrequests','too many requests','is not defined','cannot read properties','malformed json','syntax error','constraint failed','not authorized','d1_error','sqlite_error','d1_type_error','cpu time','memory limit','rate limit','query parameter','string length'];
 phrases.push('d1 db is overloaded','requests queued for too long','operation exceeded timeout','storage caused object to be reset','reset because its code was updated','replica disconnected','transient issue on remote node','cannot perform i/o on behalf of a different request','script will never generate a response','illegal invocation');
 const found=new Set<string>();let item=error;
 for(let depth=0;depth<3&&item&&typeof item==='object';depth++){const row=item as {message?:unknown;cause?:unknown};if(typeof row.message==='string')for(const phrase of phrases)if(row.message.toLowerCase().includes(phrase))found.add(phrase.replaceAll(' ','_'));item=row.cause;}
 return [...found];
}
