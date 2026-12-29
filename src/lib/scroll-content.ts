/**
 * 固定窗口布局下页面本身不滚动，滚动的是 dashboard 内容区
 * （id="erp-content-scroll"，见 dashboard-shell）。
 * 需要「回到顶部」时滚内容区；不在 dashboard 内（如登录页）时回退到窗口。
 */
export const CONTENT_SCROLL_ID = 'erp-content-scroll'

export function scrollContentToTop(behavior: ScrollBehavior = 'smooth') {
  const el = document.getElementById(CONTENT_SCROLL_ID)
  if (el) {
    el.scrollTo({ top: 0, behavior })
  } else {
    window.scrollTo({ top: 0, behavior })
  }
}
