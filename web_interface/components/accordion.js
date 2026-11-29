/**
 * Controls drawer as an accordion: each group (Source, Render, ASCII, ...) is a header button
 * that opens its body. One group is open at a time; the first is open by default.
 *
 * Why this shape: the drawer had grown past a phone screen's height, so every group was always
 * visible and the list was hard to scan. Only the headings change; each control keeps its id and
 * its handler, so what the controls do does not change. app.js still hides a whole group by
 * setting `hidden` on its .section (data-for), and that works because the .section stays the
 * outer element.
 *
 * The open group is remembered per device (localStorage). Every storage access is wrapped in
 * try/catch: private windows and blocked storage fall back to the default.
 *
 * Plain script (no module) so it loads with the other classic scripts. No animation at all, so
 * prefers-reduced-motion needs nothing extra.
 */
(function () {
    const KEY = 'pointgen.drawer.open';
    const readOpen = () => { try { return localStorage.getItem(KEY); } catch (_) { return null; } };
    const saveOpen = (key) => { try { localStorage.setItem(KEY, key); } catch (_) { /* storage blocked: stays per visit */ } };

    const slug = (text, i) => (text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'group-' + i);

    function init() {
        const sidebar = document.getElementById('sidebar');
        if (!sidebar || sidebar.dataset.accordion === 'on') return;
        sidebar.dataset.accordion = 'on';

        const groups = [];
        Array.from(sidebar.querySelectorAll(':scope > .section')).forEach((section, i) => {
            const h3 = section.querySelector(':scope > h3');
            if (!h3) return;
            const key = slug(h3.textContent, i);

            // Everything after the heading moves into the body panel, in order.
            const body = document.createElement('div');
            body.className = 'acc-body';
            body.id = 'acc-' + key;
            while (h3.nextSibling) body.appendChild(h3.nextSibling);

            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'acc-head';
            button.textContent = h3.textContent;
            button.setAttribute('aria-controls', body.id);
            button.setAttribute('aria-expanded', 'false');

            // Keep a real heading element around the button so the outline still lists the groups.
            const heading = document.createElement('h3');
            heading.className = 'acc-title';
            heading.appendChild(button);

            section.replaceChild(heading, h3);
            section.appendChild(body);
            groups.push({ key, section, button, body });
        });
        if (!groups.length) return;

        const visible = (g) => !g.section.hidden;
        let stored = readOpen();
        // null = never chosen (open the first visible group); '' = the visitor closed them all.
        let openKey;
        if (stored === null) openKey = (groups.find(visible) || groups[0]).key;
        else openKey = stored;

        const show = (key) => {
            groups.forEach((g) => {
                const open = g.key === key;
                g.button.setAttribute('aria-expanded', String(open));
                g.body.hidden = !open;
                g.section.classList.toggle('acc-open', open);
            });
        };
        show(openKey);

        groups.forEach((g) => {
            g.button.addEventListener('click', () => {
                // Tapping the open group closes it; tapping another opens it and closes the rest.
                const next = g.key === openKey ? '' : g.key;
                openKey = next;
                show(next);
                saveOpen(next);
            });
        });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
