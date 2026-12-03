'use client';

import {useMemo, useState} from 'react';
import {Button, Input, Modal, Table} from '@heroui/react';
import {
  AppEmptyState,
  AppPage,
  AppPageHeader,
  AppSection,
  AppToolbar,
} from '@remmai/rmdl-ui';

/**
 * RMDL golden example: admin list page.
 *
 * Copy this structure for business pages. Replace the seed data, columns and
 * handlers only; keep the AppPage shell and HeroUI primitives. The static gate
 * rejects hand-rolled native interactive tags, so do not reintroduce them.
 *
 * Verified against HeroUI v3.2 component contracts.
 */

type User = {
  id: string;
  name: string;
  role: string;
  enabled: boolean;
};

const seed: User[] = [
  {id: 'u-1001', name: '林岚', role: '管理员', enabled: true},
  {id: 'u-1002', name: '周远', role: '运营', enabled: true},
  {id: 'u-1003', name: '陈迟', role: '审计', enabled: false},
];

export default function UsersPage() {
  const [users, setUsers] = useState<User[]>(seed);
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState('');

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return users;
    return users.filter(user =>
      user.name.toLowerCase().includes(keyword) || user.role.toLowerCase().includes(keyword));
  }, [users, query]);

  function addUser() {
    const trimmed = name.trim();
    if (!trimmed) return;
    setUsers(prev => [
      {id: `u-${Date.now()}`, name: trimmed, role: role.trim() || '成员', enabled: true},
      ...prev,
    ]);
    setName('');
    setRole('');
  }

  function removeUser(id: string) {
    setUsers(prev => prev.filter(user => user.id !== id));
  }

  return (
    <AppPage>
      <AppPageHeader title="用户管理" description="维护账号、角色与启用状态。" />
      <AppToolbar>
        <Input
          aria-label="搜索用户"
          placeholder="搜索姓名或角色"
          value={query}
          onChange={event => setQuery(event.target.value)}
          className="w-64"
        />
        <Modal>
          <Button>新增用户</Button>
          <Modal.Backdrop>
            <Modal.Container>
              <Modal.Dialog>
                <Modal.CloseTrigger />
                <Modal.Header>
                  <Modal.Heading>新增用户</Modal.Heading>
                </Modal.Header>
                <Modal.Body>
                  <div className="flex flex-col gap-3">
                    <Input
                      aria-label="姓名"
                      placeholder="姓名"
                      value={name}
                      onChange={event => setName(event.target.value)}
                    />
                    <Input
                      aria-label="角色"
                      placeholder="角色，例如 运营"
                      value={role}
                      onChange={event => setRole(event.target.value)}
                    />
                  </div>
                </Modal.Body>
                <Modal.Footer>
                  <Button slot="close" variant="secondary">取消</Button>
                  <Button slot="close" onPress={addUser}>保存</Button>
                </Modal.Footer>
              </Modal.Dialog>
            </Modal.Container>
          </Modal.Backdrop>
        </Modal>
      </AppToolbar>
      <AppSection title="账号列表">
        <Table>
          <Table.ScrollContainer>
            <Table.Content aria-label="账号列表">
              <Table.Header>
                <Table.Column>姓名</Table.Column>
                <Table.Column>角色</Table.Column>
                <Table.Column>状态</Table.Column>
                <Table.Column>操作</Table.Column>
              </Table.Header>
              <Table.Body
                renderEmptyState={() => (
                  <AppEmptyState
                    title="没有匹配的账号"
                    description="调整搜索关键字，或新增一个账号。"
                  />
                )}
              >
                {visible.map(user => (
                  <Table.Row key={user.id}>
                    <Table.Cell>{user.name}</Table.Cell>
                    <Table.Cell>{user.role}</Table.Cell>
                    <Table.Cell>{user.enabled ? '启用' : '停用'}</Table.Cell>
                    <Table.Cell>
                      <Button size="sm" variant="danger-soft" onPress={() => removeUser(user.id)}>
                        删除
                      </Button>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Content>
          </Table.ScrollContainer>
        </Table>
      </AppSection>
    </AppPage>
  );
}
