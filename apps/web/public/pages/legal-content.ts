import type { Locale } from '@album-cloud/contracts';

export type LegalEdition = 'global' | 'cn';

export interface LegalSection {
  id: string;
  heading: string;
  paragraphs: readonly string[];
}

export interface CollectedInfoItem {
  scene: string;
  fields: string;
  sensitive: string;
  purpose: string;
  retention: string;
}

export interface ThirdPartySharingItem {
  recipient: string;
  purpose: string;
  fields: string;
  method: string;
  policyUrl: string;
}

export interface LegalChecklists {
  mainTabLabel: string;
  collectedTabLabel: string;
  collectedIntro: string;
  collectedColumns: {
    scene: string;
    fields: string;
    sensitive: string;
    purpose: string;
    retention: string;
  };
  collectedItems: readonly CollectedInfoItem[];
  thirdPartyTabLabel: string;
  thirdPartyIntro: string;
  sdkDeclarationTitle: string;
  sdkDeclarationBody: string;
  thirdPartyColumns: {
    recipient: string;
    purpose: string;
    fields: string;
    method: string;
    policyUrl: string;
  };
  thirdPartyItems: readonly ThirdPartySharingItem[];
}

export interface LegalDocument {
  title: string;
  effectiveLabel: string;
  updatedLabel: string;
  intro: string;
  sections: readonly LegalSection[];
  checklists?: LegalChecklists;
}

// 统一维护生效与更新日期以及共用表头与清单片段，确保国内与国际版本结构、条款一一对应
const LEGAL_EFFECTIVE_LABEL_ZH = '生效日期：2026年12月19日';
const LEGAL_UPDATED_LABEL_ZH = '最近更新：2026年12月19日';
const LEGAL_EFFECTIVE_LABEL_EN = 'Effective Date: December 19, 2026';
const LEGAL_UPDATED_LABEL_EN = 'Last Updated: December 19, 2026';

const ZH_COLLECTED_COLUMNS = {
  scene: '业务场景',
  fields: '收集信息字段',
  sensitive: '是否敏感信息',
  purpose: '处理目的',
  retention: '保存期限',
} as const;

const EN_COLLECTED_COLUMNS = {
  scene: 'Scenario',
  fields: 'Data Fields',
  sensitive: 'Sensitive?',
  purpose: 'Purpose',
  retention: 'Retention',
} as const;

const ZH_THIRD_PARTY_COLUMNS = {
  recipient: '服务商/合作方',
  purpose: '处理目的',
  fields: '涉及信息种类',
  method: '处理方式',
  policyUrl: '官网与规则说明',
} as const;

const EN_THIRD_PARTY_COLUMNS = {
  recipient: 'Provider / Sub-processor',
  purpose: 'Purpose',
  fields: 'Information Involved',
  method: 'Processing & Safeguards',
  policyUrl: 'Reference / Policy',
} as const;

const ZH_COLLECTED_ITEMS: readonly CollectedInfoItem[] = [
  {
    scene: '公开目录与相册浏览、短链访问与原图下载',
    fields: '基础 HTTP 请求头与必要安全日志（不存储真实 IP 归档或设备指纹）',
    sensitive: '否',
    purpose: '加载公开文件夹与相册媒体、解析短链、执行防盗链与下载权限校验',
    retention: '安全日志按最小必要周期轮转清理',
  },
  {
    scene: '本地收藏、图片级浏览历史与界面偏好',
    fields: '收藏图片索引、图片浏览时间戳、语言/深浅主题/小中图密度偏好',
    sensitive: '否',
    purpose: '在访客当前浏览器本地维持「我的收藏」「浏览历史」及界面展示偏好',
    retention: '仅存访客浏览器 localStorage，不上传服务端；清除浏览器数据或手动清空即删除',
  },
  {
    scene: '订阅提醒（Web Push）',
    fields: '浏览器 Push Subscription 推送订阅端点、加密公钥与语言偏好',
    sensitive: '否',
    purpose: '仅在访客主动开启后，用于发送新公开相册或批量上新提醒',
    retention: '访客在「更多」菜单关闭或取消浏览器通知授权后即停止推送并清理',
  },
  {
    scene: '商家管理账号登录会话',
    fields: '管理员登录凭据与 HttpOnly 会话 Cookie',
    sensitive: '是',
    purpose: '后台身份认证、目录/相册管理与权限隔离',
    retention: '会话有效期内保留，过期后自动失效',
  },
];

const EN_COLLECTED_ITEMS: readonly CollectedInfoItem[] = [
  {
    scene: 'Public Directory/Album Browsing, Short Links & Original Downloads',
    fields: 'Basic HTTP request metadata and essential security logs (no raw IP archiving or device fingerprinting)',
    sensitive: 'No',
    purpose: 'Deliver public folders and album media, resolve short links, and enforce hotlink and download permissions',
    retention: 'Security logs are rotated on a minimal necessary schedule',
  },
  {
    scene: 'Local Favorites, Photo-Level Browsing History & Display Preferences',
    fields: 'Favorited photo references, photo view timestamps, and language/theme/grid-density preferences',
    sensitive: 'No',
    purpose: 'Persist My Favorites, Viewing History, and display preferences locally in the visitor’s browser',
    retention: 'Stored solely in browser localStorage and never uploaded to our servers; removed when cleared by the visitor',
  },
  {
    scene: 'Subscription Alerts (Web Push)',
    fields: 'Browser Push Subscription endpoint, encryption keys, and locale preference',
    sensitive: 'No',
    purpose: 'Send new public album or arrival notifications only after the visitor opts in',
    retention: 'Stops immediately and is removed when toggled off in the More drawer or revoked in browser settings',
  },
  {
    scene: 'Merchant Admin Login Session',
    fields: 'Administrator sign-in credentials and HttpOnly session cookie',
    sensitive: 'Yes',
    purpose: 'Admin authentication, folder/album management, and access isolation',
    retention: 'Retained during active session lifetime and invalidated upon expiry',
  },
];

// 《第三方共享与处理者清单》严格仅披露 Cloudflare 基础设施与对象存储服务商
const ZH_THIRD_PARTY_ITEMS: readonly ThirdPartySharingItem[] = [
  {
    recipient: 'Cloudflare（含 Cloudflare R2 与边缘分发）',
    purpose: '提供边缘安全防护、公开媒体变体分发及对象存储托管',
    fields: '公开相册媒体文件及必要边缘访问安全日志',
    method: 'HTTPS 加密传输与官方服务协议及数据处理规范保障',
    policyUrl: '【基础设施/云存储服务商名称及官方隐私政策链接】',
  },
];

const EN_THIRD_PARTY_ITEMS: readonly ThirdPartySharingItem[] = [
  {
    recipient: 'Cloudflare (including Cloudflare R2 & Edge Delivery)',
    purpose: 'Edge security protection, public media variant delivery, and object storage hosting',
    fields: 'Public album media assets and essential edge security logs',
    method: 'Encrypted HTTPS transmission under Cloudflare’s official terms and DPA',
    policyUrl: '[Infrastructure / Storage Provider Name & Privacy Policy URL]',
  },
];

const ZH_PRIVACY_SHARED_SECTIONS = {
  checklist: {
    id: 'checklist',
    heading: '二、已收集个人信息清单',
    paragraphs: [
      '各业务场景收集个人信息的具体字段、敏感属性、处理目的及保存期限见《已收集个人信息清单》。',
    ],
  },
  cookies: {
    id: 'cookies',
    heading: '三、Cookie 与浏览器本地存储',
    paragraphs: [
      '1. 必要类 Cookie 与本地存储：访客端全程免登录，使用浏览器 localStorage 在本地保存「我的收藏」「浏览历史」、语言、深浅主题与小图/中图网格偏好；上述本地数据不会上传至服务端，清除浏览器缓存即同步清除。',
      '2. 商家端会话 Cookie：仅用于商家管理后台身份验证与权限控制（HttpOnly Cookie）。',
      '3. 订阅提醒与零广告追踪：本站点不开展跨站广告追踪、第三方商业埋点或个性化画像；Web Push「订阅提醒」需由访客主动开启，您可随时在「更多」菜单中关闭或退订。',
    ],
  },
  updates: {
    id: 'updates',
    heading: '八、政策更新',
    paragraphs: [
      '本站点可根据业务调整修订本政策并更新生效日期，修订内容自公布之日起生效。',
    ],
  },
  contact: {
    id: 'contact',
    heading: '九、联系我们',
    paragraphs: [
      '本政策相关事宜或个人信息权利请求，可通过【隐私保护联系邮箱】或【联系地址】联系本站点。',
    ],
  },
} as const;

const EN_PRIVACY_SHARED_SECTIONS = {
  checklist: {
    id: 'checklist',
    heading: '2. Collected Information Checklist',
    paragraphs: [
      'Data fields, sensitivity status, purposes, and retention periods for each scenario are set out in the Collected Info Checklist.',
    ],
  },
  cookies: {
    id: 'cookies',
    heading: '3. Cookies and Local Browser Storage',
    paragraphs: [
      '1. Local Browser Storage (Visitor Side): Visitors browse without creating an account. Browser localStorage is used strictly on-device to store My Favorites, photo-level Viewing History, language, light/dark theme, and grid density preferences; this data is never uploaded to our servers and is erased whenever you clear browser storage.',
      '2. Admin Session Cookie: Used exclusively for merchant admin authentication and access control (HttpOnly cookie).',
      '3. Subscription Alerts & No Ad Tracking: The Site deploys no cross-site advertising trackers, commercial analytics SDKs, or user profiling. Web Push Subscription Alerts are opt-in only and can be turned off anytime in the More menu.',
    ],
  },
  updates: {
    id: 'updates',
    heading: '8. Policy Updates',
    paragraphs: [
      'The Site may revise this Policy according to business adjustments with an updated effective date; revisions take effect upon publication.',
    ],
  },
  contact: {
    id: 'contact',
    heading: '9. Contact Us',
    paragraphs: [
      'For inquiries or data subject rights requests regarding this Policy, contact [Privacy Contact Email] or [Mailing Address].',
    ],
  },
} as const;

const ZH_TERMS_SHARED_SECTIONS = {
  scopeOperator:
    '1. 运营主体：本站点为【站点运营主体名称】运营的极简云相册站点，公开目录与相册面向访客免登录浏览，后台管理入口仅面向商家管理账号开放。',
  account: {
    id: 'account',
    heading: '三、访客免登录边界与商家管理账号',
    paragraphs: [
      '1. 访客免登录机制：本站点不向访客提供注册、登录或云端个人相册服务；访客的「我的收藏」与「浏览历史」仅存于个人设备浏览器本地。',
      '2. 商家管理账号：商家管理账号通过部署环境凭据鉴权，管理者须妥善保管凭据及登录会话，不得转借或共享管理权限。',
    ],
  },
  conduct: {
    id: 'conduct',
    heading: '四、使用规范与秩序维护',
    paragraphs: [
      '1. 合规使用：访客及管理者使用本站点服务须遵守适用法律法规、公共秩序及本条款约定，尊重他人知识产权与合法权益，不得绕过下载限制、水印保护或进行恶意抓取与攻击。',
      '2. 秩序与风控处置：对于违反适用法律法规、侵害本站点或第三方合法权益，或影响本站点安全运行与正常使用秩序的行为，本站点有权采取限制访问、封禁异常流量、移除违规内容或暂停服务等措施。',
    ],
  },
  ip: {
    id: 'ip',
    heading: '六、知识产权与开源组件',
    paragraphs: [
      '1. 本站点页面设计、商标标识、相册图文视频及自研代码知识产权归属于【站点运营主体名称】或其合法授权方；未经许可，不得擅自去除水印、批量盗图或用于非法商业用途。',
      '2. 站点集成或随客户端分发的第三方开源软件组件分别适用其各自的开源许可协议，本条款不限制用户在对应开源协议下依法享有的权利，且随构建产物保留必要的版权与许可声明。',
    ],
  },
  serviceTermination:
    '1. 服务变更与终止：本站点可根据系统维护、业务调整或合规需要调整、暂停或终止相关服务，相关变更自页面公布后生效；访客可随时停止访问或清除浏览器本地数据。',
  termsUpdate:
    '1. 条款更新：本站点可根据业务调整修订本条款并更新生效日期，修订内容自公布之日起生效。',
} as const;

const EN_TERMS_SHARED_SECTIONS = {
  scopeOperator:
    '1. Operator Identity: Operated as an independent minimalist cloud album site by [Site Operator Legal Name]; public folders and albums are accessible to visitors without sign-in, while the admin backend is restricted to merchant administrators.',
  account: {
    id: 'account',
    heading: '3. Account-Free Visitors and Merchant Admin Accounts',
    paragraphs: [
      '1. No Visitor Accounts: The Site does not offer visitor registration, login, or cloud personal albums. My Favorites and Viewing History are stored solely on the visitor’s local browser.',
      '2. Merchant Admin Accounts: Admin access is authenticated via deployment environment credentials; administrators must safeguard credentials and active sessions without lending or sharing access.',
    ],
  },
  conduct: {
    id: 'conduct',
    heading: '4. Acceptable Use and Site Security',
    paragraphs: [
      '1. Lawful Use: Visitors and administrators must comply with applicable laws and these Terms, respect intellectual property rights, and must not bypass download restrictions, watermark protections, or engage in abusive scraping or attacks.',
      '2. Enforcement Discretion: Where conduct violates applicable law, infringes third-party rights, or threatens site security or availability, the Site reserves the right to restrict access, block abusive traffic, remove content, or suspend services.',
    ],
  },
  ip: {
    id: 'ip',
    heading: '6. Intellectual Property and Open-Source Software',
    paragraphs: [
      '1. Site designs, trademarks, album photos/videos, and proprietary code belong to [Site Operator Legal Name] or its licensors. Unauthorized watermark removal, bulk scraping, or unlawful commercial redistribution is prohibited.',
      '2. Third-party open-source software components integrated into the Site or distributed with client builds remain governed by their respective open-source licenses (such as MIT, Apache-2.0, ISC, and BSD), with required copyright and license notices preserved in distributed assets.',
    ],
  },
  serviceTermination:
    '1. Service Changes & Termination: The Site may modify, suspend, or terminate services for maintenance, operational, or regulatory reasons upon notice; visitors may stop using the Site or clear local browser storage at any time.',
  termsUpdate:
    '1. Updates: These Terms may be revised according to operational adjustments with an updated effective date, taking effect upon publication.',
} as const;

export function getLegalEditionLabels(locale: Locale): {
  switcherLabel: string;
  global: string;
  cn: string;
} {
  return locale === 'zh-CN'
    ? {
        switcherLabel: '适用版本',
        global: '国际版',
        cn: '国内版',
      }
    : {
        switcherLabel: 'Edition',
        global: 'International',
        cn: 'China',
      };
}

const PRIVACY_CN_ZH: LegalDocument = {
  title: '隐私政策',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_ZH,
  updatedLabel: LEGAL_UPDATED_LABEL_ZH,
  intro:
    '本《隐私政策》由【站点运营主体名称】（以下称“本站点”）发布，适用于本站点提供的极简云相册浏览与分享服务。本站点不提供访客注册登录、在线收款或资金结算服务，并依据《中华人民共和国个人信息保护法》及 GB/T 35273-2020 规定处理必要信息。',
  sections: [
    {
      id: 'collection',
      heading: '一、个人信息的收集、使用与合法性基础',
      paragraphs: [
        '1. 业务功能区分：浏览公开文件夹与相册、短链访问、查看与下载允许下载的原图、生成分享海报与二维码属于基本浏览功能；Web Push「订阅提醒」与商家后台管理登录属于可选或管理功能，未开启订阅提醒仍可正常浏览全部公开相册。',
        '2. 主动提供与自动收集的信息：访客免登录使用本站点，收藏与图片级浏览历史仅保存在访客浏览器本地；仅当访客主动开启「订阅提醒」时记录浏览器推送订阅标识与语言偏好，或商家登录后台时校验管理员会话凭据。服务端仅保留必要安全日志，不存储真实 IP 归档，不采集设备指纹。',
        '3. 设备权限调用：仅在商家上传相册图片或视频时按操作请求调用本地相册/文件读取权限，以及在访客主动开启「订阅提醒」时请求浏览器通知权限；拒绝授权不影响公开相册正常浏览。',
        '4. 敏感信息与授权例外：依据 GB/T 35273-2020，本站点仅在商家管理账号登录场景涉及管理凭据验证（不收集访客手机号、身份证号、银行卡号或支付账户信息）。依据《中华人民共和国个人信息保护法》第十三条，为履行法定义务或保障系统安全运行所必需时，依法处理必要日志信息。',
      ],
    },
    ZH_PRIVACY_SHARED_SECTIONS.checklist,
    ZH_PRIVACY_SHARED_SECTIONS.cookies,
    {
      id: 'sharing',
      heading: '四、委托处理、信息转移与第三方外部链接',
      paragraphs: [
        '1. 站内与受托处理：本站点不出售、不向第三方共享访客个人信息用于营销或画像；站点边缘分发、安全防护及对象存储由 Cloudflare 提供并受其官方服务协议与安全规范约束。前端所用的开源基础组件仅在浏览器本地运行，不向第三方回传个人数据。详见《第三方共享与处理者清单》。',
        '2. 外部联系链接：当访客点击「联系商家」抽屉中的外部联系渠道跳转至第三方应用或网站时，该外部平台的数据处理适用其各自隐私政策，本站点不控制也不对其承担责任。',
      ],
    },
    {
      id: 'storage',
      heading: '五、数据存储与安全保护',
      paragraphs: [
        '1. 存储与期限：访客本地收藏与浏览历史仅保存于用户设备浏览器 localStorage，服务端不留存副本；Web Push 订阅标识在退订后清理；商家上传的相册媒体与配置数据在商家删除（回收站到期或彻底清理）前持续保留。',
        '2. 安全措施：全站采用 HTTPS 加密传输、HttpOnly 管理会话隔离、访问控制与私有桶防盗链保护。',
      ],
    },
    {
      id: 'rights',
      heading: '六、个人信息主体权利与本地数据清理',
      paragraphs: [
        '1. 本地数据自主控制：访客可随时在「我的收藏」「浏览历史」页面或浏览器设置中一键清空本地收藏、浏览历史与界面偏好，并可在「更多」菜单中随时关闭「订阅提醒」。',
        '2. 权利请求响应：如对本站点处理的信息存在查阅、更正、删除或投诉建议需求，可通过第九章联系方式与运营方联系。',
      ],
    },
    {
      id: 'minors',
      heading: '七、未成年人保护',
      paragraphs: [
        '1. 本站点不面向未满十八周岁的未成年人提供商家管理服务，且不主动收集十四周岁以下儿童个人信息；十四至十八周岁未成年人应在监护人指导下浏览本站点。',
      ],
    },
    ZH_PRIVACY_SHARED_SECTIONS.updates,
    ZH_PRIVACY_SHARED_SECTIONS.contact,
  ],
  checklists: {
    mainTabLabel: '隐私政策正文',
    collectedTabLabel: '已收集个人信息清单',
    collectedIntro:
      '本清单列明本站点极简云相册各场景涉及的信息字段、敏感属性、处理目的及保存期限。',
    collectedColumns: ZH_COLLECTED_COLUMNS,
    collectedItems: ZH_COLLECTED_ITEMS,
    thirdPartyTabLabel: '第三方共享与处理者清单',
    thirdPartyIntro:
      '本站点未接入第三方商业广告或统计 SDK，仅使用以下云基础设施与对象存储服务商承载站点分发与媒体存储。',
    sdkDeclarationTitle: '第三方 SDK 接入声明',
    sdkDeclarationBody:
      '本站点客户端未集成任何第三方广告、社交分享追踪或商业埋点 SDK；前端界面依赖的开源组件全部随静态资源打包并在浏览器本地执行，不向第三方上报访客信息。',
    thirdPartyColumns: ZH_THIRD_PARTY_COLUMNS,
    thirdPartyItems: ZH_THIRD_PARTY_ITEMS,
  },
};

const PRIVACY_CN_EN: LegalDocument = {
  title: 'Privacy Policy',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_EN,
  updatedLabel: LEGAL_UPDATED_LABEL_EN,
  intro:
    'This Privacy Policy is issued by [Site Operator Legal Name] (“the Site”) for its minimalist cloud album viewing and sharing service. The Site does not offer visitor accounts, online checkout, or payment settlement, and processes minimal data in accordance with the PRC Personal Information Protection Law (PIPL) and GB/T 35273-2020.',
  sections: [
    {
      id: 'collection',
      heading: '1. Collection, Use and Legal Bases of Personal Information',
      paragraphs: [
        '1. Function Scope: Browsing public folders and albums, resolving short links, viewing/downloading permitted originals, and generating share posters/QR codes constitute basic browsing functions. Opt-in Web Push Subscription Alerts and merchant admin login are optional or administrative functions; public browsing works fully without enabling alerts.',
        '2. Provided & Automatically Processed Data: Visitors browse without signing in, and favorites/viewing history stay strictly in local browser storage. Only opt-in push subscription endpoints (with locale preference) or merchant admin session credentials are processed on the server, alongside minimal security logs without raw IP archiving or device fingerprinting.',
        '3. Device Permissions: Local file/photo selection is requested only when a merchant uploads media, and browser notification permission is requested only when a visitor opts in to Subscription Alerts. Declining does not affect public browsing.',
        '4. Sensitive Information Boundary: Sensitive credentials are processed solely for merchant admin authentication; the Site does not collect visitor phone numbers, government IDs, or payment card details.',
      ],
    },
    EN_PRIVACY_SHARED_SECTIONS.checklist,
    EN_PRIVACY_SHARED_SECTIONS.cookies,
    {
      id: 'sharing',
      heading: '4. Entrusted Processing, Transfers & External Links',
      paragraphs: [
        '1. Entrusted Processing: The Site does not sell or share visitor personal information for advertising or profiling. Edge delivery, security, and object storage are provided by Cloudflare under its official service terms and security standards. Bundled open-source frontend libraries run locally without sending personal data to third parties. See the Third-Party & Sub-processor Checklist.',
        '2. External Contact Links: Following external merchant contact links in the Contact Merchant drawer directs you to third-party platforms governed by their own privacy policies, outside the Site’s control.',
      ],
    },
    {
      id: 'storage',
      heading: '5. Storage Location, Retention & Security Safeguards',
      paragraphs: [
        '1. Storage & Retention: Visitor favorites and viewing history remain solely in browser localStorage with no server copy. Web Push subscriptions are cleared upon opt-out. Merchant album media and settings are retained until deleted by the merchant (including recycle-bin expiry or permanent purge).',
        '2. Security Safeguards: The Site enforces HTTPS encryption, HttpOnly admin sessions, access controls, and private-bucket hotlink protection.',
      ],
    },
    {
      id: 'rights',
      heading: '6. Data Subject Rights and Local Data Clearing',
      paragraphs: [
        '1. Direct Local Control: Visitors may clear favorites, viewing history, and display preferences anytime via the My Favorites / Viewing History pages or browser settings, and disable Subscription Alerts anytime in the More menu.',
        '2. Rights Requests: For inquiries regarding access, correction, deletion, or complaints, contact the operator via Section 9.',
      ],
    },
    {
      id: 'minors',
      heading: '7. Protection of Minors',
      paragraphs: [
        '1. Merchant admin services are not directed to individuals under 18, and the Site does not knowingly collect personal information from children under 14. Minors aged 14 to 18 should browse under guardian guidance.',
      ],
    },
    EN_PRIVACY_SHARED_SECTIONS.updates,
    EN_PRIVACY_SHARED_SECTIONS.contact,
  ],
  checklists: {
    mainTabLabel: 'Privacy Policy',
    collectedTabLabel: 'Collected Info Checklist',
    collectedIntro:
      'This checklist details the data fields, sensitivity status, purposes, and retention periods across the Site’s cloud album scenarios.',
    collectedColumns: EN_COLLECTED_COLUMNS,
    collectedItems: EN_COLLECTED_ITEMS,
    thirdPartyTabLabel: 'Third-Party & Sub-processor Checklist',
    thirdPartyIntro:
      'The Site uses no third-party advertising or analytics SDKs and relies solely on the cloud infrastructure and object storage provider listed below.',
    sdkDeclarationTitle: 'Third-Party SDK Declaration',
    sdkDeclarationBody:
      'No third-party advertising, social tracking, or commercial analytics SDKs are embedded in the client. Bundled open-source UI libraries execute locally in the browser without transmitting visitor personal data.',
    thirdPartyColumns: EN_THIRD_PARTY_COLUMNS,
    thirdPartyItems: EN_THIRD_PARTY_ITEMS,
  },
};

const PRIVACY_GLOBAL_ZH: LegalDocument = {
  title: '隐私政策',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_ZH,
  updatedLabel: LEGAL_UPDATED_LABEL_ZH,
  intro:
    '本《隐私政策》由【站点运营主体名称】（以下称“本站点”）发布，适用于本站点提供的极简云相册浏览与分享服务。本站点不提供访客账号注册、在线收款或支付结算服务。',
  sections: [
    {
      id: 'collection',
      heading: '一、个人信息的收集、使用与合法性基础',
      paragraphs: [
        '1. 业务功能区分：浏览公开文件夹与相册、短链访问、查看与下载允许下载的原图、生成分享海报与二维码属于基本浏览功能；Web Push「订阅提醒」与商家后台管理登录属于可选或管理功能，未开启订阅提醒时仍可完整浏览公开相册。',
        '2. 主动提供与自动收集的信息：访客全程免登录，收藏与图片级浏览历史仅保存在访客浏览器 localStorage；仅在访客主动开启「订阅提醒」时记录推送订阅端点与语言偏好，或在商家登录后台时校验管理员凭据。服务端不存储真实 IP 归档，不采集设备指纹。',
        '3. 设备权限调用：仅在商家上传相册图片或视频时请求本地文件/相册读取权限，以及在访客主动开启「订阅提醒」时请求浏览器通知权限。',
        '4. 合法性基础与敏感数据边界：依据必要运行与合法利益（展示公开相册、防盗链与防范异常访问、保存后台会话）、明确同意（Web Push 订阅提醒）及法定义务处理必要数据。本站点不收集 GDPR 第九条特殊类别敏感数据，亦不收集银行卡号或支付凭证。',
      ],
    },
    ZH_PRIVACY_SHARED_SECTIONS.checklist,
    ZH_PRIVACY_SHARED_SECTIONS.cookies,
    {
      id: 'sharing',
      heading: '四、信息共享、信息转移与第三方外部链接',
      paragraphs: [
        '1. 受托处理：本站点不出售个人信息，亦不向广告网络共享数据；边缘分发、安全防护与对象存储服务由 Cloudflare 依据其官方服务协议与数据处理条款提供。前端开源基础组件仅在浏览器本地运行，不向第三方回传个人数据。详见《第三方共享与处理者清单》。',
        '2. 外部联系链接：访客点击「联系商家」抽屉中的外部社媒或联系链接后，由对应第三方平台依据其自身隐私政策处理信息，本站点不对其外部服务承担责任。',
      ],
    },
    {
      id: 'storage',
      heading: '五、数据存储、跨境传输与安全保护',
      paragraphs: [
        '1. 存储期限与跨境传输：访客收藏与浏览历史仅保留在用户本地浏览器，服务端不存副本；Web Push 订阅在退订后清理；商家相册媒体与设置持续保留至商家删除。涉及从欧洲经济区、英国或瑞士向境外传输数据时，依据标准合同条款或等效保障机制保护。',
        '2. 安全措施：全站启用 HTTPS 传输加密、HttpOnly 管理会话、权限隔离与对象存储防盗链保护。',
      ],
    },
    {
      id: 'rights',
      heading: '六、个人信息主体权利与地区声明',
      paragraphs: [
        '1. 权利行使与本地清理：访客可随时在「我的收藏」「浏览历史」或浏览器设置中清空本地数据，并在「更多」菜单中关闭「订阅提醒」。适用法域的数据主体亦可通过第九章联系方式行使依法享有的访问、更正、删除、限制、反对或撤回同意权利。',
        '2. 自动化决策与广告说明：本站点不实施基于用户画像的自动化决策，不出售个人信息，不共享个人信息用于跨上下文行为广告。',
      ],
    },
    {
      id: 'minors',
      heading: '七、未成年人保护',
      paragraphs: [
        '1. 本站点不面向未满十三周岁或适用法域法定数字同意年龄的儿童提供商家管理服务，且不主动收集该年龄段儿童个人数据。',
      ],
    },
    ZH_PRIVACY_SHARED_SECTIONS.updates,
    ZH_PRIVACY_SHARED_SECTIONS.contact,
  ],
  checklists: {
    mainTabLabel: '隐私政策正文',
    collectedTabLabel: '已收集个人信息清单',
    collectedIntro:
      '本清单列明本站点极简云相册各场景涉及的信息字段、敏感属性、处理目的及保存期限。',
    collectedColumns: ZH_COLLECTED_COLUMNS,
    collectedItems: ZH_COLLECTED_ITEMS,
    thirdPartyTabLabel: '第三方共享与处理者清单',
    thirdPartyIntro:
      '本站点未接入第三方商业广告或统计 SDK，仅使用以下云基础设施与对象存储服务商承载站点分发与媒体存储。',
    sdkDeclarationTitle: '第三方 SDK 接入声明',
    sdkDeclarationBody:
      '本站点客户端未集成任何第三方广告、社交追踪或商业埋点 SDK；前端开源组件全部随静态资源打包并在浏览器本地执行，不向第三方回传访客个人数据。',
    thirdPartyColumns: ZH_THIRD_PARTY_COLUMNS,
    thirdPartyItems: ZH_THIRD_PARTY_ITEMS,
  },
};

const PRIVACY_GLOBAL_EN: LegalDocument = {
  title: 'Privacy Policy',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_EN,
  updatedLabel: LEGAL_UPDATED_LABEL_EN,
  intro:
    'This Privacy Policy is issued by [Site Operator Legal Name] (“the Site”) for its minimalist cloud album viewing and sharing service. The Site does not offer visitor registration, online checkout, or payment processing.',
  sections: [
    {
      id: 'collection',
      heading: '1. Collection, Use and Legal Bases of Personal Information',
      paragraphs: [
        '1. Function Scope: Browsing public folders and albums, resolving short links, viewing/downloading permitted originals, and generating share posters/QR codes constitute basic browsing functions. Opt-in Web Push Subscription Alerts and merchant admin login are optional or administrative functions; public browsing remains fully available without enabling alerts.',
        '2. Provided & Automatically Processed Data: Visitors browse without signing in, and favorites/viewing history stay strictly in browser localStorage. Only opt-in push subscription endpoints (with locale preference) or merchant admin session credentials are processed on our servers, alongside essential security logs without raw IP archiving or device fingerprinting.',
        '3. Device Permissions: Local file/photo selection is requested only when a merchant uploads media, and browser notification permission is requested only when a visitor opts in to Subscription Alerts.',
        '4. Legal Bases & Sensitive Data Boundaries: Processing relies on Legitimate Interests & Essential Operation (serving public albums, hotlink/abuse mitigation, and admin session security), Explicit Consent (Web Push Subscription Alerts), and Legal Obligations. No GDPR Article 9 special category data or payment card details are collected or stored.',
      ],
    },
    EN_PRIVACY_SHARED_SECTIONS.checklist,
    EN_PRIVACY_SHARED_SECTIONS.cookies,
    {
      id: 'sharing',
      heading: '4. Data Sharing, Transfers & External Links',
      paragraphs: [
        '1. Sub-processors: The Site does not sell personal data or share it for advertising. Edge delivery, security, and object storage are provided by Cloudflare under its official terms and Data Processing Addendum. Bundled open-source UI libraries run locally without transmitting personal data to third parties. See the Third-Party & Sub-processor Checklist.',
        '2. External Contact Links: Following external links in the Contact Merchant drawer takes you to third-party platforms governed by their own privacy policies, outside the Site’s control.',
      ],
    },
    {
      id: 'storage',
      heading: '5. Storage, Transfers & Security Safeguards',
      paragraphs: [
        '1. Storage & Cross-Border Transfers: Visitor favorites and viewing history remain solely in local browser storage with no server copy. Web Push subscriptions are removed upon opt-out. Merchant album media and settings are retained until deleted by the merchant. Transfers from the EEA, UK, or Switzerland rely on Standard Contractual Clauses or equivalent safeguards.',
        '2. Security Safeguards: The Site uses HTTPS encryption, HttpOnly admin sessions, access isolation, and private-bucket hotlink protection.',
      ],
    },
    {
      id: 'rights',
      heading: '6. Privacy Rights and Regional Notices',
      paragraphs: [
        '1. Rights & Local Control: Visitors may clear local favorites, viewing history, and display preferences anytime in-app or via browser settings, and turn off Subscription Alerts anytime in the More menu. Data subjects in applicable jurisdictions may also exercise access, rectification, erasure, restriction, objection, or consent-withdrawal rights via Section 9.',
        '2. No Profiling or Ad Sharing: The Site performs no profiling-based automated decision-making, does not sell personal information, and does not share personal information for cross-context behavioral advertising.',
      ],
    },
    {
      id: 'minors',
      heading: '7. Protection of Minors',
      paragraphs: [
        '1. Merchant admin services are not directed to children under 13 or the applicable digital consent age, and the Site does not knowingly collect personal data from children in that age group.',
      ],
    },
    EN_PRIVACY_SHARED_SECTIONS.updates,
    EN_PRIVACY_SHARED_SECTIONS.contact,
  ],
  checklists: {
    mainTabLabel: 'Privacy Policy',
    collectedTabLabel: 'Collected Info Checklist',
    collectedIntro:
      'This checklist details the data fields, sensitivity status, purposes, and retention periods across the Site’s cloud album scenarios.',
    collectedColumns: EN_COLLECTED_COLUMNS,
    collectedItems: EN_COLLECTED_ITEMS,
    thirdPartyTabLabel: 'Third-Party & Sub-processor Checklist',
    thirdPartyIntro:
      'The Site uses no third-party advertising or analytics SDKs and relies solely on the cloud infrastructure and object storage provider listed below.',
    sdkDeclarationTitle: 'Third-Party SDK Declaration',
    sdkDeclarationBody:
      'No third-party advertising, social tracking, or commercial analytics SDKs are embedded in the client. Bundled open-source UI libraries execute locally in the browser without transmitting visitor personal data.',
    thirdPartyColumns: EN_THIRD_PARTY_COLUMNS,
    thirdPartyItems: EN_THIRD_PARTY_ITEMS,
  },
};

const TERMS_CN_ZH: LegalDocument = {
  title: '服务条款',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_ZH,
  updatedLabel: LEGAL_UPDATED_LABEL_ZH,
  intro:
    '本《服务条款》（以下称“本条款”）由访问或使用本站点服务的用户与【站点运营主体名称】（以下称“本站点”）共同缔结。浏览公开目录与相册、下载原图、使用分享与订阅提醒功能，或使用商家管理账号登录本站点，即视为接受本条款。',
  sections: [
    {
      id: 'scope',
      heading: '一、协议范围与主体说明',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.scopeOperator,
        '2. 规则与适用年龄：本站点公布的《隐私政策》及页面公告构成本条款组成部分。未满十八周岁未成年人须在监护人指导下使用本站点服务。',
      ],
    },
    {
      id: 'service',
      heading: '二、服务内容与使用许可',
      paragraphs: [
        '1. 服务内容与使用许可：在遵守本条款的前提下，授予非独占、不可转让的访问权限，用于浏览公开文件夹与相册、切换小图/中图与单图高清预览、在允许时下载原图、使用浏览器本地「我的收藏」与「浏览历史」、生成分享海报与二维码、查看商家联系名片以及按需开启 Web Push「订阅提醒」。',
        '2. 服务定位与功能页清单：极简云相册展示与私域分发服务；访客端功能清单：公开目录与文件夹、相册网格与大图详情、我的收藏、浏览历史、联系商家抽屉、海报/二维码分享及法律说明。',
      ],
    },
    ZH_TERMS_SHARED_SECTIONS.account,
    ZH_TERMS_SHARED_SECTIONS.conduct,
    {
      id: 'external',
      heading: '五、非交易平台与外部联系说明',
      paragraphs: [
        '1. 纯展示定位：本站点仅提供云相册图文视频展示、原图分发与商家联系名片展示，不提供在线下单、在线收款或资金担保结算服务。',
        '2. 外部沟通与站外行为划分：访客通过「联系商家」抽屉跳转至外部社媒、电话或其他第三方渠道后，后续沟通、报价、付款、履约与售后均发生于站外，由双方另行约定并受对应外部平台规则及适用法律约束，本站点不承担中介或担保责任。',
      ],
    },
    ZH_TERMS_SHARED_SECTIONS.ip,
    {
      id: 'termination',
      heading: '七、服务变更、免责与责任限制',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.serviceTermination,
        '2. 免责与责任限制：本站点按“现状”及“可用状态”提供服务，不就服务连续可用性、内容准确性或特定结果作出明示或默示保证；在法律允许范围内，本站点不对不可抗力、基础网络故障、外部平台或用户终端导致的间接损失或利润损失承担赔偿责任（法律禁止排除的责任除外）。',
      ],
    },
    {
      id: 'about',
      heading: '八、条款更新、适用法律与联系',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.termsUpdate,
        '2. 适用法律与联系：适用中华人民共和国法律，争议协商不成的由运营主体所在地有管辖权人民法院管辖。疑问与申诉可通过《隐私政策》第九章联系方式提交。',
      ],
    },
  ],
};

const TERMS_CN_EN: LegalDocument = {
  title: 'Terms of Service',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_EN,
  updatedLabel: LEGAL_UPDATED_LABEL_EN,
  intro:
    'These Terms of Service (“Terms”) are entered into by users accessing or using the Site and [Site Operator Legal Name] (“the Site”). Browsing public directories or albums, downloading originals, using sharing or subscription alerts, or signing in with a merchant admin account constitutes acceptance.',
  sections: [
    {
      id: 'scope',
      heading: '1. Scope and Operator Identity',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.scopeOperator,
        '2. Rules & Age Requirements: The Privacy Policy and site notices form part of these Terms. Minors under 18 require guardian guidance when using Site services.',
      ],
    },
    {
      id: 'service',
      heading: '2. Service Scope and License',
      paragraphs: [
        '1. Features & License: Subject to these Terms, grants a non-exclusive, non-transferable right to browse public folders and albums, switch grid density and inspect full-size photos, download permitted originals, use browser-local My Favorites and Viewing History, generate share posters and QR codes, view merchant contact cards, and opt in to Web Push Subscription Alerts.',
        '2. Service Positioning & Functional Pages: Minimalist cloud album showcase and sharing service. Visitor pages include Public Directory & Folders, Album Grid & Photo Detail, My Favorites, Viewing History, Contact Merchant Drawer, Share Poster/QR, and Legal Policies.',
      ],
    },
    EN_TERMS_SHARED_SECTIONS.account,
    EN_TERMS_SHARED_SECTIONS.conduct,
    {
      id: 'external',
      heading: '5. Non-Transactional Site and External Contact Separation',
      paragraphs: [
        '1. Showcase-Only Positioning: The Site provides cloud album media display, permitted downloads, and merchant contact cards only; it does not provide online ordering, checkout, or payment settlement.',
        '2. Off-Site Separation: Any communication, quotation, payment, fulfillment, or after-sales conducted after leaving the Site via the Contact Merchant drawer takes place off-site under separate agreement and applicable third-party terms, without Site intermediary or guarantee liability.',
      ],
    },
    EN_TERMS_SHARED_SECTIONS.ip,
    {
      id: 'termination',
      heading: '7. Service Changes, Disclaimers and Liability Limits',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.serviceTermination,
        '2. Disclaimers & Liability Limits: The Site is provided on an “as is” and “as available” basis without warranties of continuous availability, accuracy, or fitness for a particular purpose. To the extent permitted by law, the Site is not liable for indirect or lost-profit damages arising from force majeure, network failures, external platforms, or user devices, except where liability cannot be excluded by law.',
      ],
    },
    {
      id: 'about',
      heading: '8. Updates, Governing Law and Contact',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.termsUpdate,
        '2. Governing Law & Contact: Governed by PRC law; unresolved disputes go to a competent People’s Court in the operator’s jurisdiction. Inquiries or appeals may use Section 9 of the Privacy Policy.',
      ],
    },
  ],
};

const TERMS_GLOBAL_ZH: LegalDocument = {
  title: '服务条款',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_ZH,
  updatedLabel: LEGAL_UPDATED_LABEL_ZH,
  intro:
    '本《服务条款》（以下称“本条款”）由访问或使用本站点服务的用户与【站点运营主体名称】（以下称“本站点”）共同缔结。浏览公开目录与相册、下载原图、使用分享与订阅提醒功能，或使用商家管理账号登录本站点，即视为接受本条款。',
  sections: [
    {
      id: 'scope',
      heading: '一、协议范围与主体说明',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.scopeOperator,
        '2. 规则与适用年龄：本站点公布的《隐私政策》及页面公告构成本条款组成部分。使用本站点服务须达到所在地区法定年龄，未达年龄者须经父母或法定监护人同意。',
      ],
    },
    {
      id: 'service',
      heading: '二、服务内容与使用许可',
      paragraphs: [
        '1. 服务内容与使用许可：在遵守本条款的前提下，授予非独占、不可转让的访问权限，用于浏览公开文件夹与相册、切换小图/中图与单图高清预览、在允许时下载原图、使用浏览器本地「我的收藏」与「浏览历史」、生成分享海报与二维码、查看商家联系名片以及按需开启 Web Push「订阅提醒」。',
        '2. 服务定位与功能页清单：极简云相册展示与分发服务；访客端功能清单：公开目录与文件夹、相册网格与大图详情、我的收藏、浏览历史、联系商家抽屉、海报/二维码分享及法律说明。',
      ],
    },
    ZH_TERMS_SHARED_SECTIONS.account,
    ZH_TERMS_SHARED_SECTIONS.conduct,
    {
      id: 'external',
      heading: '五、非交易平台与外部联系说明',
      paragraphs: [
        '1. 纯展示定位：本站点仅提供云相册媒体展示、原图分发与商家联系名片展示，不提供在线下单、在线结账或资金结算服务。',
        '2. 外部沟通与站外行为划分：访客通过「联系商家」抽屉跳转至外部第三方平台或联系方式后，所有站外沟通、付款、履约与售后均不受本条款约束，本站点不承担中介或担保赔偿责任。',
      ],
    },
    ZH_TERMS_SHARED_SECTIONS.ip,
    {
      id: 'termination',
      heading: '七、服务变更、免责与责任限制',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.serviceTermination,
        '2. 免责与责任限制：本站点按“现状”及“可用状态”提供服务，不就服务连续可用性、内容准确性或特定结果作出明示或默示保证；在法律允许范围内，本站点不对不可抗力、基础网络故障、外部平台或用户终端导致的间接损失或利润损失承担赔偿责任（法律禁止排除的责任除外）。',
      ],
    },
    {
      id: 'about',
      heading: '八、条款更新、适用法律与联系',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.termsUpdate,
        '2. 适用法律与联系：受【站点运营主体所在地法律】管辖，不妨碍受保护法域消费者适用当地不可克减的保护法及向当地法院提起诉讼。疑问与申诉可通过《隐私政策》第九章联系方式提交。',
      ],
    },
  ],
};

const TERMS_GLOBAL_EN: LegalDocument = {
  title: 'Terms of Service',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_EN,
  updatedLabel: LEGAL_UPDATED_LABEL_EN,
  intro:
    'These Terms of Service (“Terms”) are entered into by users accessing or using the Site and [Site Operator Legal Name] (“the Site”). Browsing public directories or albums, downloading originals, using sharing or subscription alerts, or signing in with a merchant admin account constitutes acceptance.',
  sections: [
    {
      id: 'scope',
      heading: '1. Scope and Operator Identity',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.scopeOperator,
        '2. Rules & Age Requirements: The Privacy Policy and site notices form part of these Terms. Users must meet the legal minimum age in their jurisdiction or obtain parent/guardian consent.',
      ],
    },
    {
      id: 'service',
      heading: '2. Service Scope and License',
      paragraphs: [
        '1. Features & License: Subject to these Terms, grants a non-exclusive, non-transferable right to browse public folders and albums, switch grid density and inspect full-size photos, download permitted originals, use browser-local My Favorites and Viewing History, generate share posters and QR codes, view merchant contact cards, and opt in to Web Push Subscription Alerts.',
        '2. Service Positioning & Functional Pages: Minimalist cloud album showcase and sharing service. Visitor pages include Public Directory & Folders, Album Grid & Photo Detail, My Favorites, Viewing History, Contact Merchant Drawer, Share Poster/QR, and Legal Policies.',
      ],
    },
    EN_TERMS_SHARED_SECTIONS.account,
    EN_TERMS_SHARED_SECTIONS.conduct,
    {
      id: 'external',
      heading: '5. Non-Transactional Site and External Contact Separation',
      paragraphs: [
        '1. Showcase-Only Positioning: The Site provides cloud album media display, permitted downloads, and merchant contact cards only; it does not provide online ordering, checkout, or payment settlement.',
        '2. Off-Site Separation: Any communication, quotation, payment, fulfillment, or after-sales conducted off-site via external contact links sits outside these Terms without Site guarantee or intermediary liability.',
      ],
    },
    EN_TERMS_SHARED_SECTIONS.ip,
    {
      id: 'termination',
      heading: '7. Service Changes, Disclaimers and Liability Limits',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.serviceTermination,
        '2. Disclaimers & Liability Limits: The Site is provided on an “as is” and “as available” basis without warranties of continuous availability, accuracy, or fitness for a particular purpose. To the extent permitted by law, the Site is not liable for indirect or lost-profit damages arising from force majeure, network failures, external platforms, or user devices, except where liability cannot be excluded by law.',
      ],
    },
    {
      id: 'about',
      heading: '8. Updates, Governing Law and Contact',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.termsUpdate,
        '2. Governing Law & Contact: Governed by the laws of [Operator Jurisdiction], without limiting non-waivable local consumer protections or local court rights in protected jurisdictions. Inquiries or appeals may use Section 9 of the Privacy Policy.',
      ],
    },
  ],
};

export interface LegalDocumentContext {
  storeName?: string | null;
  legalEntityName?: string | null;
  contactEmail?: string | null;
  contactAddress?: string | null;
  infraProviderName?: string | null;
  storageProviderName?: string | null;
  infraProviderPolicyUrl?: string | null;
}

function interpolateLegalText(
  text: string,
  locale: Locale,
  ctx: LegalDocumentContext,
): string {
  const isZh = locale === 'zh-CN';
  const operator =
    ctx.legalEntityName?.trim() ||
    ctx.storeName?.trim() ||
    (isZh ? '本云相册站点' : 'this Cloud Album Site');
  const email =
    ctx.contactEmail?.trim() ||
    ctx.contactAddress?.trim() ||
    (isZh ? '站点公开联系渠道' : 'the site contact channel');
  const address =
    ctx.contactAddress?.trim() ||
    (isZh ? '站点公开联系页所列地址/渠道' : 'the address/channel listed on the site contact drawer');
  const infraName = ctx.infraProviderName?.trim() || 'Cloudflare';
  const storageName = ctx.storageProviderName?.trim() || 'Cloudflare R2';
  const combinedInfra =
    infraName === storageName ? infraName : `${infraName} / ${storageName}`;
  const infraUrl =
    ctx.infraProviderPolicyUrl?.trim() ||
    (combinedInfra.toLowerCase().includes('cloudflare')
      ? 'https://www.cloudflare.com/privacypolicy/'
      : '');
  const infraProvider = infraUrl
    ? isZh
      ? `${combinedInfra}（${infraUrl}）`
      : `${combinedInfra} (${infraUrl})`
    : combinedInfra;
  const jurisdiction = isZh
    ? '站点运营主体所在地适用法律'
    : 'applicable laws of the operator jurisdiction';

  return text
    .replaceAll('【站点运营主体名称】', operator)
    .replaceAll('[Site Operator Legal Name]', operator)
    .replaceAll('【隐私保护联系邮箱】', email)
    .replaceAll('[Privacy Contact Email]', email)
    .replaceAll('【联系地址】', address)
    .replaceAll('[Mailing Address]', address)
    .replaceAll('【基础设施或云存储服务商名称及官方隐私政策链接】', infraProvider)
    .replaceAll('【基础设施/云存储服务商名称及官方隐私政策链接】', infraProvider)
    .replaceAll('[Infrastructure or Cloud Storage Provider Name & Privacy Policy URL]', infraProvider)
    .replaceAll('[Infrastructure / Storage Provider Name & Privacy Policy URL]', infraProvider)
    .replaceAll('【站点运营主体所在地法律】', jurisdiction)
    .replaceAll('[Operator Jurisdiction]', jurisdiction);
}

function mapLegalStrings<T>(value: T, mapper: (text: string) => string): T {
  if (typeof value === 'string') {
    return mapper(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => mapLegalStrings(item, mapper)) as T;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).map(([k, v]) => [
      k,
      mapLegalStrings(v, mapper),
    ]);
    return Object.fromEntries(entries) as T;
  }
  return value;
}

function resolveLegalDocument(
  doc: LegalDocument,
  locale: Locale,
  ctx: LegalDocumentContext,
): LegalDocument {
  return mapLegalStrings(doc, (text) => interpolateLegalText(text, locale, ctx));
}

export function getLegalDocument(
  kind: 'privacy' | 'terms',
  locale: Locale,
  edition: LegalEdition = locale === 'en-US' ? 'global' : 'cn',
  context: LegalDocumentContext = {},
): LegalDocument {
  let raw: LegalDocument;
  if (kind === 'privacy') {
    if (edition === 'global') {
      raw = locale === 'zh-CN' ? PRIVACY_GLOBAL_ZH : PRIVACY_GLOBAL_EN;
    } else {
      raw = locale === 'zh-CN' ? PRIVACY_CN_ZH : PRIVACY_CN_EN;
    }
  } else if (edition === 'global') {
    raw = locale === 'zh-CN' ? TERMS_GLOBAL_ZH : TERMS_GLOBAL_EN;
  } else {
    raw = locale === 'zh-CN' ? TERMS_CN_ZH : TERMS_CN_EN;
  }
  return resolveLegalDocument(raw, locale, context);
}
