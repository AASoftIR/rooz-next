// KDE Plasma 6: pin Rooz's ONLY non-fullscreen window to the bottom-right
// of its actual work area. Does not touch any other application.
(function () {
    const MARGIN = 12;
    const attached = new Set();
    const saved = new Map();
    let applying = false;

    function isRooz(win) {
        if (!win) return false;
        const app = (String(win.resourceClass || '') + ' ' + String(win.resourceName || '')).toLowerCase();
        const title = String(win.caption || '');
        if (title.startsWith('Rooz — Companion [') || title.endsWith('[X11]') || title.endsWith('[free]')) return false;
        return app.split(/\s+/).some(x => x === 'rooz' || x === 'ir.aasoft.rooz') ||
               title === 'Rooz — Daily Companion';
    }

    function anchor(win) {
        if (applying || !isRooz(win) || win.fullScreen || win.minimized || win.move || win.resize) return;
        const rect = win.frameGeometry;
        if (!rect || rect.width <= 0 || rect.height <= 0) return;
        // The KWin 6 API accepts the target window directly. It computes the
        // panel-free work area, even with multiple screens and custom panels.
        const area = workspace.clientArea(KWin.WorkArea, win);
        if (!area || area.width <= 0 || area.height <= 0) return;
        // Compact is a fixed-size mode, even immediately after leaving fullscreen.
        const size = saved.get(win) || rect;
        const w = Math.min(size.width, Math.max(100, area.width - 2 * MARGIN));
        const h = Math.min(size.height, Math.max(100, area.height - 2 * MARGIN));
        const x = Math.round(area.x + area.width - w - MARGIN);
        const y = Math.round(area.y + area.height - h - MARGIN);
        if (Math.abs(rect.x - x) <= 1 && Math.abs(rect.y - y) <= 1 &&
            Math.abs(rect.width - w) <= 1 && Math.abs(rect.height - h) <= 1) return;
        applying = true;
        try { win.frameGeometry = Qt.rect(x, y, w, h); }
        finally { applying = false; }
    }

    function pet(win){
        const title=String(win?.caption||'');const match=/^Rooz — Companion \[(left|middle|right)\]$/.exec(title);if(!match)return false;
        const app=(String(win.resourceClass||'')+' '+String(win.resourceName||'')).toLowerCase();if(!app.split(/\s+/).some(x=>x==='rooz'||x==='ir.aasoft.rooz'))return false;
        if(!attached.has(win)){attached.add(win);if(win.captionChanged)win.captionChanged.connect(()=>pet(win));if(win.windowShown)win.windowShown.connect(()=>pet(win));if(win.outputChanged)win.outputChanged.connect(()=>pet(win));}
        const area=workspace.clientArea(KWin.WorkArea,win),r=win.frameGeometry;if(!area||!r||!r.width)return true;
        const free=Math.max(0,area.width-r.width-2*MARGIN);const x=area.x+MARGIN+(match[1]==='left'?0:match[1]==='middle'?free/2:free);const y=area.y+Math.max(0,area.height-r.height-MARGIN);
        if(Math.abs(r.x-x)>1||Math.abs(r.y-y)>1)win.frameGeometry=Qt.rect(Math.round(x),Math.round(y),r.width,r.height);return true;
    }
    function attach(win) {
        if(pet(win))return;
        if (!isRooz(win) || attached.has(win)) return;
        attached.add(win);
        // Do not anchor on every geometry change: that prevents dragging the
        // assistant/widget and fights the user's own window placement.
        saved.set(win, win.frameGeometry);
        if (win.frameGeometryChanged) win.frameGeometryChanged.connect(function () {if (!applying && !win.fullScreen) saved.set(win, win.frameGeometry);});
        if (win.fullScreenChanged) win.fullScreenChanged.connect(function () { anchor(win); });
        if (win.outputChanged) win.outputChanged.connect(function () { anchor(win); });
        if (win.windowShown) win.windowShown.connect(function () { anchor(win); });
        if (win.minimizedChanged) win.minimizedChanged.connect(function () { anchor(win); });
        anchor(win);
    }

    workspace.windowAdded.connect(attach);
    if (workspace.windowActivated) workspace.windowActivated.connect(function(win){attach(win);});
    if (workspace.activeWindowChanged) workspace.activeWindowChanged.connect(function(win){attach(win);});
    // Rooz hides instead of terminating. Re-anchor whenever it is shown again.
    if (workspace.windowShown) workspace.windowShown.connect(attach);
    // When activated during an existing session, anchor an already-open Rooz.
    for (const win of workspace.stackingOrder) attach(win);
})();
