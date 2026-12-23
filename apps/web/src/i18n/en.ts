// en-US resource bundle: domain modules plus aligned enum labels.
import admin from './en/admin.js';
import common from './en/common.js';
import push from './en/push.js';
import settings from './en/settings.js';
import social from './en/social.js';

const en: Record<string, string> = {
  ...common,
  ...settings,
  ...admin,
  ...push,
  ...social,

  'enum.availability.available': 'Available',
  'enum.availability.limited': 'Limited stock',
  'enum.availability.out_of_stock': 'Out of stock',
  'enum.availability.contact_for_price': 'Contact for price',

  'enum.publishStatus.draft': 'draft',
  'enum.publishStatus.published': 'published',
  'enum.publishStatus.archived': 'archived',

  'enum.visibility.public': 'Public',
  'enum.visibility.private': 'Private',
  'enum.visibility.password_later': 'Password',

  'enum.orderStatus.pending': 'Pending',
  'enum.orderStatus.submitted': 'Submitted',
  'enum.orderStatus.accepted': 'Accepted',
  'enum.orderStatus.confirmed': 'Confirmed',
  'enum.orderStatus.completed': 'Completed',
  'enum.orderStatus.cancelled': 'Cancelled',

  'enum.leadStatus.new': 'New',
  'enum.leadStatus.contacted': 'Contacted',
  'enum.leadStatus.closed': 'Closed',

  'enum.paymentStatus.unpaid': 'Unpaid',
  'enum.paymentStatus.pending': 'Pending',
  'enum.paymentStatus.paid': 'Paid',
  'enum.paymentStatus.failed': 'Failed',
  'enum.paymentStatus.refunded': 'Refunded',

  'enum.commentStatus.pending': 'Pending review',
  'enum.commentStatus.approved': 'Approved',
  'enum.commentStatus.hidden': 'Hidden',

  'enum.mediaKind.image': 'Image',
  'enum.mediaKind.video': 'Video',

  'enum.similarityReason.perceptual_hash': 'Visual match',
  'enum.similarityReason.filename': 'Filename match',

  'enum.analyticsEvent.album_view': 'Album views',
  'enum.analyticsEvent.product_view': 'Product views',
  'enum.analyticsEvent.search': 'Searches',
  'enum.analyticsEvent.contact_click': 'Contact clicks',
  'enum.analyticsEvent.share_click': 'Share clicks',
  'enum.analyticsEvent.download': 'Downloads',
  'enum.analyticsEvent.reaction': 'Reactions',
  'enum.analyticsEvent.favorite': 'Favorites',
  'enum.analyticsEvent.comment_submitted': 'Comments',

  'enum.analyticsTarget.album': 'Album',
  'enum.analyticsTarget.product': 'Product',
  'enum.analyticsTarget.media': 'Media',
  'enum.analyticsTarget.store': 'Store',
};

export default en;
