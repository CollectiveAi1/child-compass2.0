// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CenterDocument, DashboardData, User } from '@compass/shared';
import { useSession } from '../lib/session';
import { audienceChoices, sharedWith, uploadCenterFile } from '../lib/files';
import { FamilyFiles, FileCabinet } from './FileCabinet';

const director: User = { id: 'user-admin', centerId: 'center-1', name: 'Sarah Johnson', email: 'a@x.test', role: 'admin', avatar: 'SJ', classroomIds: [], childIds: [] };
const teacher: User = { ...director, id: 'user-teacher', name: 'Jordan Ellis', role: 'teacher', classroomIds: ['room-sunbeams'] };

const file = (overrides: Partial<CenterDocument>): CenterDocument => ({ id: 'doc', centerId: 'center-1', name: 'File', category: 'other', contentType: 'application/pdf', size: 2048, uploadedBy: 'Sarah Johnson', uploadedById: 'user-admin', uploadedAt: '2026-12-10T10:00:00Z', ...overrides });

const data = {
  classrooms: [{ id: 'room-sunbeams', name: 'Sunbeams' }],
  children: [{ id: 'child-1', firstName: 'Mia', lastName: 'Morgan', classroomId: 'room-sunbeams' }],
  documents: [
    file({ id: 'd1', name: 'Parent handbook', category: 'policies', audience: 'everyone' }),
    file({ id: 'd2', name: 'Mia permission slip', category: 'forms', audience: 'family', childId: 'child-1', note: 'Please sign by Friday' }),
    file({ id: 'd3', name: 'Staff meeting notes', audience: 'staff' }),
    file({ id: 'd4', name: 'Sunbeams plan', category: 'curriculum', audience: 'classroom', classroomId: 'room-sunbeams', uploadedBy: 'Jordan Ellis', uploadedById: 'user-teacher' }),
  ],
  fileStorage: { mode: 'inline', maxBytes: 3 * 1024 * 1024 },
} as unknown as DashboardData;

function renderWith(user: User, ui: React.ReactElement) {
  useSession.setState({ token: 'token', user });
  return render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
beforeEach(() => useSession.setState({ token: null, user: null }));

describe('file sharing helpers', () => {
  it('describes who can see each file', () => {
    expect(data.documents.map(document => sharedWith(document, data))).toEqual(['Everyone', 'Mia Morgan’s family', 'All staff', 'Sunbeams classroom']);
    expect(sharedWith(file({ audience: 'admins' }), data)).toBe('Directors only');
    expect(sharedWith(file({}), data)).toBe('All staff');
  });

  it('offers teachers no way to share with every family, and parents none at all', () => {
    expect(audienceChoices('admin').map(choice => choice.value)).toContain('everyone');
    expect(audienceChoices('teacher').map(choice => choice.value)).not.toContain('everyone');
    expect(audienceChoices('parent')).toEqual([]);
  });

  it('sends small files inline', async () => {
    const fetchMock = vi.fn(async () => json(file({ id: 'new' }), 201));
    vi.stubGlobal('fetch', fetchMock);
    await uploadCenterFile(new File(['hello'], 'hello.txt', { type: 'text/plain' }), { name: 'Hello', category: 'other', audience: 'staff' }, undefined, 'token');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/documents');
    expect(JSON.parse(String(init.body))).toMatchObject({ name: 'Hello', size: 5, contentType: 'text/plain', dataUrl: expect.stringMatching(/^data:text\/plain;base64,/) });
  });

  it('sends large files straight to file storage, then saves them', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/documents/uploads') return json({ uploadUrl: 'https://storage.test/upload?token=t', ticket: 'signed-ticket' }, 201);
      if (url.startsWith('https://storage.test/')) return json({ Key: 'x' });
      return json(file({ id: 'new', storage: 'bucket' }), 201);
    });
    vi.stubGlobal('fetch', fetchMock);
    const big = new File([new Uint8Array(4 * 1024 * 1024)], 'tour.mp4', { type: 'video/mp4' });
    const saved = await uploadCenterFile(big, { name: 'Tour', category: 'other', audience: 'everyone' }, { mode: 'bucket', maxBytes: 25 * 1024 * 1024 }, 'token');
    expect(saved.id).toBe('new');
    const calls = fetchMock.mock.calls.map(call => [call[0], (call as unknown as [string, RequestInit])[1]?.method]);
    expect(calls).toEqual([['/api/documents/uploads', 'POST'], ['https://storage.test/upload?token=t', 'PUT'], ['/api/documents/uploads/complete', 'POST']]);
    const start = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(start.dataUrl).toBeUndefined();
    expect(start.size).toBe(4 * 1024 * 1024);
  });

  it('stops a file over the size limit before sending anything', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const big = new File([new Uint8Array(4 * 1024 * 1024)], 'big.pdf');
    await expect(uploadCenterFile(big, { name: 'Big', category: 'other', audience: 'staff' }, undefined, 'token')).rejects.toThrow(/up to 3\.0 MB/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('FileCabinet', () => {
  it('lets a director share and remove every file', () => {
    renderWith(director, <FileCabinet data={data} title="Files"/>);
    expect(screen.getByRole('button', { name: /upload file/i })).toBeInTheDocument();
    for (const name of ['Parent handbook', 'Mia permission slip', 'Staff meeting notes', 'Sunbeams plan']) {
      expect(screen.getByRole('button', { name: `Share ${name}` })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: `Delete ${name}` })).toBeInTheDocument();
    }
    expect(screen.getByText('Mia Morgan’s family')).toBeInTheDocument();
    expect(screen.getByText('Please sign by Friday')).toBeInTheDocument();
  });

  it('lets a teacher manage only their own uploads', () => {
    renderWith(teacher, <FileCabinet data={data} title="Files"/>);
    expect(screen.getByRole('button', { name: 'Download Parent handbook' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share Parent handbook' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete Parent handbook' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Share Sunbeams plan' })).toBeInTheDocument();
  });

  it('asks who should see a new file, with classroom and family pickers', async () => {
    renderWith(director, <FileCabinet data={data} title="Files"/>);
    await userEvent.click(screen.getByRole('button', { name: /upload file/i }));
    const dialog = screen.getByRole('dialog');
    const audience = within(dialog).getByLabelText(/who can see it/i);
    expect(within(audience).getAllByRole('option').map(option => option.textContent)).toContain('Everyone at the center');
    await userEvent.selectOptions(audience, 'family');
    expect(within(dialog).getByLabelText(/family of/i)).toHaveValue('child-1');
    await userEvent.selectOptions(audience, 'classroom');
    expect(within(dialog).getByLabelText(/^classroom/i)).toHaveValue('room-sunbeams');
    expect(within(dialog).getByRole('button', { name: /upload/i })).toBeDisabled();
  });

  it('filters by category', async () => {
    renderWith(director, <FileCabinet data={data} title="Files"/>);
    await userEvent.click(screen.getByRole('button', { name: 'Forms (1)' }));
    expect(screen.getByText('Mia permission slip')).toBeInTheDocument();
    expect(screen.queryByText('Parent handbook')).not.toBeInTheDocument();
  });
});

describe('FamilyFiles', () => {
  it('lists what was shared with the family, to download only', () => {
    const family = { ...data, documents: data.documents.slice(0, 2), fileStorage: undefined } as DashboardData;
    renderWith({ ...director, role: 'parent', id: 'user-parent' }, <FamilyFiles data={family}/>);
    expect(screen.getByRole('button', { name: 'Download Parent handbook' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download Mia permission slip' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /upload/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();
  });

  it('says so when nothing has been shared yet', () => {
    renderWith({ ...director, role: 'parent' }, <FamilyFiles data={{ ...data, documents: [] } as DashboardData}/>);
    expect(screen.getByText(/nothing has been shared with your family yet/i)).toBeInTheDocument();
  });
});
