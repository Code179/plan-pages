"use strict";

const { Plugin, Notice } = require("obsidian");

// Eine Notiz ist eine Plan-Notiz, wenn in den Properties "cssclasses: plan" steht.
function istPlanNotiz(app, datei) {
  if (!datei || datei.extension !== "md") return false;
  const fm = app.metadataCache.getFileCache(datei)?.frontmatter;
  if (!fm) return false;
  let klassen = fm.cssclasses ?? fm.cssclass ?? [];
  if (typeof klassen === "string") klassen = klassen.split(/[\s,]+/);
  if (!Array.isArray(klassen)) return false;
  return klassen.some((k) => String(k).trim().toLowerCase() === "plan");
}

module.exports = class PlanPagesPlugin extends Plugin {
  onload() {
    // Desktop: kleine Anzeige unten rechts. (Auf dem Handy gibt es keine Statusleiste.)
    this.statusAnzeige = this.addStatusBarItem();
    const aktualisieren = () => {
      const datei = this.app.workspace.getActiveFile();
      this.statusAnzeige.setText(istPlanNotiz(this.app, datei) ? "📋 Plan" : "");
    };
    this.registerEvent(this.app.workspace.on("file-open", aktualisieren));
    this.registerEvent(this.app.metadataCache.on("changed", aktualisieren));
    this.app.workspace.onLayoutReady(aktualisieren);

    // Mac und Handy: Befehl zum Testen.
    this.addCommand({
      id: "ist-plan-notiz",
      name: "Ist das eine Plan-Notiz?",
      callback: () => {
        const datei = this.app.workspace.getActiveFile();
        new Notice(istPlanNotiz(this.app, datei) ? "Ja, das ist eine Plan-Notiz." : "Nein, keine Plan-Notiz.");
      },
    });
  }
};

module.exports.istPlanNotiz = istPlanNotiz;
