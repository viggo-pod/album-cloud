// zh-CN 资源汇总：按领域模块导入，叠加枚举代码标签（enum.<family>.<code>）。
import admin from './zh-CN/admin.js';
import common from './zh-CN/common.js';
import push from './zh-CN/push.js';
import settings from './zh-CN/settings.js';
import social from './zh-CN/social.js';

const zhCN: Record<string, string> = {
  ...common,
  ...settings,
  ...admin,
  ...push,
  ...social,

  // 枚举映射：与 en.ts 一一对应，供 enumLabel() 统一查表
  'enum.availability.available': '在售',
  'enum.availability.limited': '少量库存',
  'enum.availability.out_of_stock': '售罄',
  'enum.availability.contact_for_price': '联系询价',

  'enum.publishStatus.draft': '草稿',
  'enum.publishStatus.published': '已发布',
  'enum.publishStatus.archived': '已归档',

  'enum.visibility.public': '公开',
  'enum.visibility.private': '私密',
  'enum.visibility.password_later': '密码访问',

  'enum.orderStatus.pending': '待确认',
  'enum.orderStatus.submitted': '已提交',
  'enum.orderStatus.accepted': '已接单',
  'enum.orderStatus.confirmed': '已确认',
  'enum.orderStatus.completed': '已完成',
  'enum.orderStatus.cancelled': '已取消',

  'enum.leadStatus.new': '待跟进',
  'enum.leadStatus.contacted': '已联系',
  'enum.leadStatus.closed': '已完结',

  'enum.paymentStatus.unpaid': '未付款',
  'enum.paymentStatus.pending': '付款处理中',
  'enum.paymentStatus.paid': '已付款',
  'enum.paymentStatus.failed': '付款失败',
  'enum.paymentStatus.refunded': '已退款',

  'enum.commentStatus.pending': '待审核',
  'enum.commentStatus.approved': '已通过',
  'enum.commentStatus.hidden': '已隐藏',

  'enum.mediaKind.image': '图片',
  'enum.mediaKind.video': '视频',

  'enum.similarityReason.perceptual_hash': '视觉相似',
  'enum.similarityReason.filename': '文件名相似',

  'enum.analyticsEvent.album_view': '相册浏览',
  'enum.analyticsEvent.product_view': '商品浏览',
  'enum.analyticsEvent.search': '搜索次数',
  'enum.analyticsEvent.contact_click': '联系点击',
  'enum.analyticsEvent.share_click': '分享点击',
  'enum.analyticsEvent.download': '图片下载',
  'enum.analyticsEvent.reaction': '互动表态',
  'enum.analyticsEvent.favorite': '加入收藏',
  'enum.analyticsEvent.comment_submitted': '提交评论',

  'enum.analyticsTarget.album': '相册',
  'enum.analyticsTarget.product': '商品',
  'enum.analyticsTarget.media': '素材',
  'enum.analyticsTarget.store': '店铺',
};

export default zhCN;
