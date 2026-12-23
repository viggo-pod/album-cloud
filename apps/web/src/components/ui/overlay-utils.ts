/** 判断 Radix 弹窗/抽屉的外部交互是否落在允许豁免的浮层内。 */
export function shouldIgnoreOutsideInteraction(
  event: {
    target: EventTarget | null;
    currentTarget: EventTarget | null;
  },
  selector: string,
): boolean {
  const { target, currentTarget } = event;
  return (
    target instanceof Element &&
    Boolean(target.closest(selector)) &&
    (!(currentTarget instanceof Element) || !currentTarget.contains(target))
  );
}
