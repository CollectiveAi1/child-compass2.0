import { useState } from 'react';
import { Send } from 'lucide-react';
import type { DashboardData } from '@compass/shared';
import { Avatar, Button } from '../../components/ui';
import { useMarkThreadRead, useMessage } from '../../hooks/useCompass';
import { useSession } from '../../lib/session';
import { fmtTime, roomName, SectionHead } from './common';

export function CommunicationsTab({ data }: { data: DashboardData }) {
  const user = useSession(state => state.user)!;
  const send = useMessage();
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  // Every enrolled child's family is listed, so a director can write to a
  // family before any parent has signed in; families with messages come first.
  const lastAt = (childId: string) => data.messages.filter(item => item.childId === childId).at(-1)?.createdAt ?? '';
  const conversations = [...data.children].sort((a, b) => lastAt(b.id).localeCompare(lastAt(a.id)) || a.firstName.localeCompare(b.firstName));
  const [error, setError] = useState('');
  const activeChild = conversations.find(child => child.id === conversationId) ?? conversations[0];
  const thread = activeChild ? data.messages.filter(item => item.childId === activeChild.id) : [];
  const unreadFor = (childId: string) => data.messages.filter(item => item.childId === childId && item.senderId !== user.id && !item.readBy.includes(user.id)).length;
  // Reading a conversation clears its unread badge.
  useMarkThreadRead(thread, user.id);

  return <>
    <SectionHead title="Communications" subtitle="Direct, documented messaging with every enrolled family."/>
    <section className="messages-page panel">
      <aside>
        <p className="eyebrow">Family inbox</p><h2>Conversations</h2>
        {conversations.map(child => { const last = data.messages.filter(item => item.childId === child.id).at(-1); const unread = unreadFor(child.id); return <button key={child.id} className={child.id === activeChild?.id ? 'active' : ''} onClick={() => setConversationId(child.id)}>
          <Avatar label={`${child.firstName} ${child.lastName}`} tone={child.avatar}/>
          <span><b>{child.firstName}’s family</b><small>{last ? last.body : child.guardianIds.length ? 'Start the conversation' : 'No parent login yet'}</small></span>
          {unread ? <i>{unread}</i> : null}
        </button>; })}
        {!conversations.length ? <p className="empty-note">No families yet. Add children on the Children page and their families show up here.</p> : null}
      </aside>
      {activeChild ? <main>
        <header><Avatar label={`${activeChild.firstName} ${activeChild.lastName}`} tone={activeChild.avatar}/><div><b>{activeChild.firstName}’s family</b><small>{roomName(data, activeChild.classroomId)} · Parents & guardians of {activeChild.firstName}</small></div></header>
        <div className="chat-thread">{thread.map(item => <div key={item.id} className={item.senderId === user.id ? 'mine' : ''}><span>{item.body}</span><time>{fmtTime(item.createdAt)}</time></div>)}{!thread.length ? <p className="empty-note">No messages yet — say hello!</p> : null}</div>
        {!activeChild.guardianIds.length ? <p className="empty-note">No parent has signed in for {activeChild.firstName} yet. They’ll see your messages once you invite them from {activeChild.firstName}’s profile on the Children page and they sign in.</p> : null}
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <form onSubmit={async event => {
          event.preventDefault(); if (!message.trim()) return; setError('');
          try { await send.mutateAsync({ childId: activeChild.id, body: message }); setMessage(''); } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not send this message.'); }
        }}>
          <input value={message} onChange={event => setMessage(event.target.value)} placeholder={`Message ${activeChild.firstName}’s family…`}/>
          <Button className="button-primary" disabled={!message.trim() || send.isPending}><Send/></Button>
        </form>
      </main> : null}
    </section>
  </>;
}
