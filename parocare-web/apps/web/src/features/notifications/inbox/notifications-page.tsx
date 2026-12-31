'use client';

import { Permission, useCan } from '@parocare/permissions';
import {
  Button,
  EmptyState,
  NoAccessState,
  PageHeader,
  Pagination,
  StatusBadge,
} from '@parocare/ui';
import Link from 'next/link';
import { useState } from 'react';

import { Loaded } from '../../records/query-state';
import { useInbox, useMarkRead, useUnreadCount, type Notification } from './api';
import { FollowUps } from './follow-ups';
import { categoryLabel, dateTime } from './format';

const PAGE_SIZE = 20;

function Inbox({
  items,
  canUpdate,
  onRead,
}: {
  items: Notification[];
  canUpdate: boolean;
  onRead: (id: string) => void;
}) {
  if (items.length === 0) {
    return <EmptyState title="No notifications yet" />;
  }
  return (
    <ul aria-label="Notifications" className="divide-y rounded-lg border bg-card">
      {items.map((item) => (
        <li key={item.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
          <div className="flex min-w-0 flex-col items-start gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={item.category === 'delivery' ? 'warning' : 'info'}>
                {categoryLabel(item.category)}
              </StatusBadge>
              <span className={item.readAt ? '' : 'font-semibold'}>{item.title}</span>
              {item.readAt ? null : <span className="text-xs text-primary-hover">New</span>}
            </div>
            <p className="text-muted-foreground">{item.body}</p>
            <p className="text-xs text-muted-foreground">{dateTime(item.createdAt)}</p>
          </div>
          <div className="flex gap-2">
            {item.link && item.link !== '/notifications' ? (
              <Button asChild variant="outline" size="small">
                <Link
                  href={item.link}
                  {...(canUpdate ? { onClick: () => onRead(item.id) } : {})}
                  aria-label={`Open: ${item.title}`}
                >
                  Open
                </Link>
              </Button>
            ) : null}
            {item.readAt || !canUpdate ? null : (
              <Button
                variant="ghost"
                size="small"
                aria-label={`Mark read: ${item.title}`}
                onClick={() => onRead(item.id)}
              >
                Mark read
              </Button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function NotificationsPage() {
  const canRead = useCan(Permission.notifications.inbox.read);
  const canUpdate = useCan(Permission.notifications.inbox.update);
  const canFollowUp = useCan(Permission.notifications.deliveries.read);
  const unread = useUnreadCount();
  // Here rather than in the list, so an action outlives the list being hidden.
  const markRead = useMarkRead();
  const [page, setPage] = useState(1);
  const inbox = useInbox(page, PAGE_SIZE, canRead);
  return (
    <>
      <PageHeader
        title="Notifications"
        description="News about your work and anything that needs a call"
        action={
          unread.data?.unread && canUpdate ? (
            <Button variant="outline" onClick={() => markRead.mutate('all')}>
              Mark all read
            </Button>
          ) : null
        }
      />
      {canFollowUp ? <FollowUps covered={inbox.unconfirmed !== null} /> : null}
      {canRead ? (
        <Loaded query={inbox} what="notifications">
          {({ items, pagination }) => (
            <>
              <Inbox items={items} canUpdate={canUpdate} onRead={(id) => markRead.mutate(id)} />
              {items.length === 0 ? null : <Pagination {...pagination} onPageChange={setPage} />}
            </>
          )}
        </Loaded>
      ) : (
        <NoAccessState />
      )}
    </>
  );
}
