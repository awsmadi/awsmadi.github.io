// While the phone nav sheet is open, the rest of the page is inert — the same containment
// the kit gives its own actionbar. The kit toggles .is-open on the header; this observer
// mirrors that state onto every other top-level region (main, the site footer, and anything
// added beside them later, so no landmark stays reachable under the sheet), and releases it
// on close or on the kit's desktop handler removing the class.
const nav = document.querySelector('header.nav');
const rest = [...document.querySelectorAll('body > :not(header.nav):not(script):not(template)')];
if (nav && rest.length) {
  const apply = () => {
    const open = nav.classList.contains('is-open');
    rest.forEach((el) => { el.inert = open; });
  };
  new MutationObserver(apply).observe(nav, { attributes: true, attributeFilter: ['class'] });
  apply();
}
