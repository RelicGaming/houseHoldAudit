/*
 * The "Save to Rooftree" bookmark. It runs on whatever listing page you are looking at, reads
 * what is on the screen and opens Rooftree with it, after the # so that no server or proxy
 * sees it. Kept to plain statements and block comments: it is joined into one line.
 * It only gathers; working out what is what happens in Rooftree (import-logic.ts), so
 * improving that never means adding the bookmark again.
 */
(appUrl) => {
  const all = (selector) => Array.from(document.querySelectorAll(selector));
  const clean = (value, most) =>
    String(value || '')
      .trim()
      .slice(0, most);
  const meta = {};
  all('meta[property], meta[name]').forEach((tag) => {
    const key = tag.getAttribute('property') || tag.getAttribute('name');
    if (/^(og:|description$)/.test(key) && !meta[key]) {
      meta[key] = clean(tag.getAttribute('content'), 2000);
    }
  });
  let room = 200000;
  const heading = document.querySelector('h1');
  const clip = {
    url: location.href,
    title: clean(document.title, 500),
    heading: clean(heading && heading.innerText, 500),
    meta: meta,
    data: all('script[type="application/ld+json"]')
      .map((script) => script.textContent || '')
      .filter((text) => text && (room -= text.length) >= 0),
    labels: all('[aria-label]')
      .map((element) => clean(element.getAttribute('aria-label'), 80))
      .filter((label) => /bed|bath|car|parking|garage|land|area/i.test(label))
      .slice(0, 40),
    images: all('img')
      .filter((image) => image.naturalWidth >= 400)
      .map((image) => image.currentSrc || image.src)
      .filter(Boolean)
      .slice(0, 60),
    text: clean(document.body.innerText, 40000),
  };
  const url = appUrl + '/listings/import#page=' + encodeURIComponent(JSON.stringify(clip));
  const tab = window.open(url);
  if (tab) {
    tab.opener = null;
  } else {
    location.assign(url);
  }
};
