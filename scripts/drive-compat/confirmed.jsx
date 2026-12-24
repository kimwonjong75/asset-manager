import React from 'react';
import {createRoot} from 'react-dom/client';
import {unzipSync} from 'fflate';
import {googleDriveService as drive} from '../../services/googleDriveService';
import {useDriveLedger} from '../../hooks/useDriveLedger';
import {useBackup} from '../../hooks/useBackup';
import {sampleLedger} from './sampleLedger.mjs';
import {mergeSellRecords} from '../../utils/sellRecords';
import {sha256} from '../../utils/ledgerCodec';

export {drive,sampleLedger};
export async function checkConfirmed(trial,writeCount,stage,extra) {
  const check=(ok,label)=>{if(!ok)throw Error('검증 중단 · '+label)};
  const wait=async(fn,label)=>{
    for(let i=0;i<900;i++){if(fn())return;await new Promise(resolve=>setTimeout(resolve,50))}
    check(false,label);
  };
  const {before,after}=sampleLedger(trial);
  const seed=drive.createLedger();
  await seed.open();
  await seed.start();
  await seed.save(JSON.stringify(before));
  seed.close();
  const mount=async()=>{
    const host=document.createElement('div');
    document.body.appendChild(host);
    const root=createRoot(host);
    const api={onError:msg=>{api.error=msg},onProgress:msg=>{api.message=msg},close:()=>{root.unmount();host.remove()}};
    function Test(){
      const ledger=useDriveLedger(api.onProgress);
      const backup=useBackup({isSignedIn:true,readConfirmed:ledger.readConfirmed,onError:api.onError,onProgress:api.onProgress});
      React.useEffect(()=>{api.ledger=ledger;api.backup=backup});
      return null;
    }
    root.render(<Test/>);
    await wait(()=>api.ledger,'mount');
    api.text=await api.ledger.open();
    await wait(()=>!api.ledger.controls.storageNotice,'open');
    return api;
  };
  const capture=async api=>{
    let zip;
    const old=URL.createObjectURL,click=HTMLAnchorElement.prototype.click;
    try {
      URL.createObjectURL=b=>{zip=b;return old.call(URL,b)};
      HTMLAnchorElement.prototype.click=function(){};
      await api.backup.exportConfirmed();
    } finally {URL.createObjectURL=old;HTMLAnchorElement.prototype.click=click}
    return zip;
  };
  stage('자동 백업과 당일 제한 확인');
  const a=await mount();
  await a.backup.performBackup();
  await wait(()=>a.backup.backupList.length===1,'automatic');
  const morning=a.backup.lastBackup;
  check(morning.generation===2&&!morning.manual,'automatic generation');
  const autoCount=writeCount();
  await a.backup.performBackup();
  check(autoCount===writeCount(),'daily gate');
  stage('부분 매도 저장과 미저장 편집 차단');
  a.ledger.request(JSON.stringify(after));
  await wait(()=>a.ledger.controls.savePending,'queued');
  check(!await capture(a)&&a.error?.includes('대기'),'dirty');
  await wait(()=>a.message==='Google Drive 저장 상태를 확인했습니다.','partial save');
  await wait(()=>!a.ledger.controls.savePending,'ready after save');
  a.close();
  const b=await mount();
  check(b.text===JSON.stringify(after),'content after reconnect');
  stage('재접속 후 ZIP·확인 기록·매도 대조');
  const writes=writeCount();
  const blob=await capture(b);
  check(blob&&writes===writeCount(),'read only');
  const zip=unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const record=JSON.parse(new TextDecoder().decode(zip[Object.keys(zip).find(n=>n.endsWith('-record.json'))]));
  const content=new TextDecoder().decode(zip[record.fileName]);
  const raw=JSON.parse(content);
  check(record.exportSHA256===await sha256(content)&&content===b.text&&record.generation===3&&
    record.counts.comparisons===1&&record.counts.sells===2&&record.counts.unresolvedSells===0&&
    mergeSellRecords(raw.sellHistory,raw.assets).filter(s=>s.id==='new-partial').length===1&&
    JSON.stringify(raw.taxBook.comparisons)===JSON.stringify(before.taxBook.comparisons),'summary');
  stage('당일 수동 백업과 중복 클릭 검사');
  await Promise.all([b.backup.performBackup(true),b.backup.performBackup(true)]);
  await wait(()=>b.backup.backupList.length===2,'manual');
  const manual=b.backup.lastBackup;
  check(manual.manual&&manual.generation===3&&manual.fileId!==morning.fileId,'manual generation');
  b.backup.updateSettings({enabled:false,retentionCount:10});
  stage('자동 백업이 꺼진 상태에서 수동 백업');
  await b.backup.performBackup(true);
  await wait(()=>b.backup.backupList.length===3,'disabled');
  const disabled=b.backup.lastBackup;
  check(disabled.manual&&disabled.generation===3&&disabled.fileId!==manual.fileId,'disabled manual');
  for (const result of [morning,manual,disabled]) {
    const match=b.backup.backupList.find(item=>item.fileId===result.fileId);
    check(match&&match.generation===result.generation&&match.createdTime===result.at&&
      await drive.readBackup(match.fileId)===JSON.stringify(result===morning?before:after),'backup readback');
  }
  const out={generation:record.generation,readOnlyWrites:0,partialSale:1,priorStatement:1,
    dirtyBlocked:true,autoSkippedSecond:true,verifiedBackups:[morning,manual,disabled].map(x=>[x.generation,x.manual,x.at])};
  if(extra) await extra({b,capture,wait,check,out});
  b.close();
  const fresh=await mount();
  check(fresh.backup.lastBackup?.at===disabled.at,'persisted timestamp');
  const other=drive.createLedger();
  await other.open();
  stage('다른 세션 선행 저장 차단');
  await other.save(JSON.stringify({...after,syntheticRevision:4}));
  const count=writeCount();
  check(!await capture(fresh)&&fresh.error&&writeCount()===count,'stale');
  fresh.close();
  return {record,out:{...out,staleBlocked:true}};
}
