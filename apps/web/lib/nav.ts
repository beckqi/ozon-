import {
  GalleryVerticalEnd,
  History,
  Images,
  Languages,
  type LucideIcon,
  PanelsTopLeft,
  ScanLine,
  Settings,
} from 'lucide-react';

export interface NavItem {
  id: string;
  labelKey: string;
  href: string;
  icon: LucideIcon;
  enabled: boolean;
  label?: string;
  group?: 'create' | 'manage';
  comingInEpic?: number;
}

/**
 * Single source of truth for sidebar navigation. EPIC-6 enables only
 * Dashboard; the other 8 items render as `aria-disabled` with a tooltip
 * pointing at the EPIC that will land them.
 */
export const SIDEBAR_NAV_ITEMS: readonly NavItem[] = [
  {
    id: 'mvp',
    labelKey: 'sidebar.mvp',
    href: '/mvp',
    icon: ScanLine,
    label: '单张洗图',
    group: 'create',
    enabled: true,
  },
  {
    id: 'localize',
    labelKey: 'sidebar.localize',
    href: '/localize',
    icon: Languages,
    group: 'create',
    enabled: true,
  },
  {
    id: 'mainSet',
    labelKey: 'sidebar.mainSet',
    href: '/main-set',
    icon: Images,
    label: '主图套图',
    group: 'create',
    enabled: true,
  },
  {
    id: 'detailSet',
    labelKey: 'sidebar.detailSet',
    href: '/detail-set',
    icon: PanelsTopLeft,
    label: '详情页套图',
    group: 'create',
    enabled: true,
  },
  {
    id: 'queue',
    labelKey: 'sidebar.queue',
    href: '/queue',
    icon: History,
    label: '生成记录',
    group: 'manage',
    enabled: true,
  },
  {
    id: 'catalog',
    labelKey: 'sidebar.catalog',
    href: '/catalog',
    icon: GalleryVerticalEnd,
    label: '作品库',
    group: 'manage',
    enabled: true,
  },
  {
    id: 'settings',
    labelKey: 'sidebar.settings',
    href: '/settings',
    icon: Settings,
    label: '设置',
    group: 'manage',
    enabled: true,
  },
];
