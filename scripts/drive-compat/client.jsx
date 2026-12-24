import React from 'react';
import {createRoot} from 'react-dom/client';
import {usePortfolioData} from './hooks/usePortfolioData';
import {googleDriveService as drive} from './services/googleDriveService';

// Only replace identity and the HTTP transport. Exercise the real Drive queries, state and queue.
drive.initialize = async () => {};
drive.isSignedIn = () => true;
drive.getCurrentUser = () => ({name:'Local',email:'test@example.invalid'});
drive.accessToken = 'offline-test';
drive.folderId = 'sandbox';
export function mount(storage, Notice) {
  drive.authenticatedFetch = storage.fetch;
  const api = {};
  function Reader() {
    const d = usePortfolioData();
    React.useEffect(() => { api.current = d; });
    const notice = d.ledger?.storageNotice;
    return notice && Notice ? <Notice key={notice.kind} notice={notice} controls={d.ledger} /> : null;
  }
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  api.node = node;
  root.render(React.createElement(Reader));
  api.dispose = () => { root.unmount(); node.remove(); };
  return api;
}
