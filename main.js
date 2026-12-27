"use strict";
const obsidian = require("obsidian");
const { Plugin, PluginSettingTab, Setting, NumberValue, StringValue, BasesEntry, BasesQueryResult } = obsidian;

const DEFAULTS = {
  casas: "auto",            // "auto" ou "0".."6"
  textos: true,             // formata resultados de toFixed() e "R$ 1234.50" em fórmulas
  ignorar: ["ano", "year", "cartão"], // propriedades que ficam sem formatação
};

/** Compara nomes sem diferenciar maiúsculas nem acentos: "Cartão" = "cartao". */
const normalize = (s) => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();

/** Ajustes salvos + padrões. A 1.0.0 guardava as propriedades num texto ("excluidas"). */
function loadSettings(data) {
  const s = Object.assign({}, DEFAULTS, data);
  if (Array.isArray(data?.ignorar)) s.ignorar = [...data.ignorar];
  else if (typeof data?.excluidas === "string") {
    s.ignorar = data.excluidas.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
    if (!s.ignorar.some((x) => normalize(x) === "cartao")) s.ignorar.push("cartão");
  } else s.ignorar = [...DEFAULTS.ignorar];
  delete s.excluidas;
  return s;
}

const formatters = new Map();
function formatter(casas) {
  if (!formatters.has(casas)) {
    const opt = casas === "auto"
      ? { maximumFractionDigits: 20 }
      : { minimumFractionDigits: +casas, maximumFractionDigits: +casas };
    formatters.set(casas, new Intl.NumberFormat("pt-BR", opt));
  }
  return formatters.get(casas);
}

/** 1234567.89 -> "1.234.567,89". Devolve null quando não há o que formatar. */
function formatNumber(n, casas = "auto") {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  // 15 dígitos significativos eliminam ruído binário (0.1 + 0.2 = 0.30000000000000004).
  const s = formatter(casas).format(casas === "auto" ? Number(n.toPrecision(15)) : n);
  return /^-[0.,]+$/.test(s) ? s.slice(1) : s; // sem "-0"
}

const TEXTO = /^(-?\s*(?:R\$|US\$|\$|€|£)\s*)?(-?)(\d+)(?:\.(\d+))?(\s*%)?$/;

/**
 * Texto que é só um número com ponto decimal, com moeda ou % opcionais: "1234.50", "R$ 1234.5", "12.3%".
 * Inteiros puros ficam como estão (podem ser códigos), e 3 casas também ("1.234" pode já ser milhar).
 */
function formatText(s) {
  const m = TEXTO.exec(s);
  if (!m) return null;
  const [, moeda = "", sinal, int, dec, pct = ""] = m;
  if (!dec && !moeda && !pct) return null;
  if (dec && dec.length === 3) return null;
  if (int.length > 1 && int[0] === "0") return null;
  return moeda + sinal + int.replace(/\B(?=(\d{3})+$)/g, ".") + (dec ? "," + dec : "") + pct;
}

/** Substitui obj[name] e devolve a função que desfaz, mesmo se outro plugin tiver envolvido depois. */
function patch(obj, name, make) {
  const own = Object.prototype.hasOwnProperty.call(obj, name);
  const original = obj[name];
  if (typeof original !== "function") return () => {};
  let active = true;
  const replacement = make(original);
  const wrapper = function (...args) {
    return (active ? replacement : original).apply(this, args);
  };
  obj[name] = wrapper;
  return () => {
    active = false;
    if (obj[name] !== wrapper) return;
    if (own) obj[name] = original;
    else delete obj[name];
  };
}

class NumerosPtBr extends Plugin {
  async onload() {
    this.settings = loadSettings(await this.loadData());
    this.parseExcluded();
    this.origin = new WeakMap(); // valor -> id da propriedade de onde veio
    this.addSettingTab(new Ajustes(this.app, this));

    if (!NumberValue || !BasesEntry) {
      new obsidian.Notice("Números pt-BR: este Obsidian não tem a API do Bases (1.10 ou superior).");
      return;
    }
    this.patchValues();
    this.patchSummaries();
    this.patchInputs();
    this.refreshSoon = obsidian.debounce(() => this.refresh(), 500, true);
    if (this.app.workspace.layoutReady) this.refresh();
    this.register(() => window.setTimeout(() => this.refresh(), 0));
  }

  parseExcluded() {
    this.excluded = new Set(this.settings.ignorar.map(normalize));
  }

  isExcluded(prop) {
    if (!prop) return false;
    const p = normalize(prop);
    return this.excluded.has(p) || this.excluded.has(p.replace(/^(note|formula|file)\./, ""));
  }

  /** Texto a exibir para um valor do Bases, ou null para manter o original. */
  display(value, prop) {
    if (this.isExcluded(prop)) return null;
    if (value instanceof NumberValue) return formatNumber(value.data, this.settings.casas);
    if (this.settings.textos && value instanceof StringValue && typeof value.data === "string") {
      return formatText(value.data);
    }
    return null;
  }

  // Fórmulas, listas, cartões, kanban e títulos de grupo.
  patchValues() {
    const plugin = this;
    this.register(patch(BasesEntry.prototype, "getValue", (original) => function (prop) {
      const value = original.apply(this, arguments);
      if (value instanceof NumberValue || value instanceof StringValue) plugin.origin.set(value, prop);
      return value;
    }));

    const propOf = (value, el) => plugin.origin.get(value) ?? el.closest?.("[data-property]")?.dataset.property;

    this.register(patch(NumberValue.prototype, "renderTo", (original) => function (el) {
      const text = plugin.display(this, propOf(this, el));
      if (text === null) return original.apply(this, arguments);
      el.setText(text);
    }));

    this.register(patch(StringValue.prototype, "renderTo", (original) => function (el) {
      const prop = propOf(this, el);
      const text = String(prop).startsWith("formula.") ? plugin.display(this, prop) : null;
      if (text === null) return original.apply(this, arguments);
      el.setText(text);
    }));
  }

  // Rodapé de resumos: o Obsidian escreve value.toString(), então devolve uma cópia que se escreve em pt-BR.
  patchSummaries() {
    if (!BasesQueryResult) return;
    const plugin = this;
    this.register(patch(BasesQueryResult.prototype, "getSummaryValue", (original) => function (ctrl, entries, prop) {
      const value = original.apply(this, arguments);
      const text = plugin.display(value, prop);
      if (text === null) return value;
      return Object.create(value, { toString: { value: () => text } });
    }));
  }

  // Propriedades editáveis na tabela: são <input type="number">, que não aceita separadores.
  patchInputs() {
    const widget = this.app.metadataTypeManager?.registeredTypeWidgets?.number;
    if (!widget) return;
    const plugin = this;
    this.register(patch(widget, "render", (original) => function (el, value, ctx) {
      const editor = original.apply(this, arguments);
      try {
        if (el.hasClass("bases-table-cell")) plugin.decorate(el, ctx?.key);
      } catch (e) {
        console.error("Números pt-BR:", e);
      }
      return editor;
    }));
  }

  decorate(cell, prop) {
    const input = cell.querySelector(":scope > input");
    if (!input || this.isExcluded(prop)) return;
    const view = cell.createSpan({ cls: "nptbr-view", attr: { "aria-hidden": "true" } });
    const update = () => {
      const text = input.value === "" ? null : formatNumber(Number(input.value), this.settings.casas);
      view.setText(text ?? "");
      input.toggleClass("nptbr-input", text !== null);
      if (text === null) return;
      const { paddingLeft, paddingRight, fontSize } = input.win.getComputedStyle(input);
      view.setCssStyles({ paddingLeft, paddingRight, fontSize });
    };
    update();
    input.win.requestAnimationFrame(update); // a célula pode ainda não estar na página
    input.addEventListener("input", update);
    input.addEventListener("blur", () => input.win.setTimeout(update, 0));
  }

  /** Redesenha as abas que mostram um Bases. */
  refresh() {
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view?.containerEl?.querySelector(".bases-view")) leaf.rebuildView?.();
    });
  }

  async save() {
    this.parseExcluded();
    await this.saveData(this.settings);
    this.refreshSoon?.();
  }
}

class Ajustes extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl, plugin } = this;
    const s = plugin.settings;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Casas decimais")
      .setDesc("Automático mostra as casas que o número tem. Uma quantidade fixa arredonda só a exibição.")
      .addDropdown((d) => {
        d.addOption("auto", "Automático");
        for (let i = 0; i <= 6; i++) d.addOption(String(i), String(i));
        d.setValue(s.casas).onChange((v) => { s.casas = v; plugin.save(); });
      });

    new Setting(containerEl)
      .setName("Formatar textos numéricos em fórmulas")
      .setDesc("Inclui o resultado de toFixed() e textos como \"R$ 1234.50\" e \"12.5%\".")
      .addToggle((t) => t.setValue(s.textos).onChange((v) => { s.textos = v; plugin.save(); }));

    new Setting(containerEl)
      .setName("Propriedades ignoradas")
      .setDesc("Propriedades do frontmatter que ficam sem formatação, como anos e códigos (2026 não vira 2.026). Maiúsculas e acentos não fazem diferença.")
      .setHeading();

    let input;
    const add = () => {
      const have = new Set(s.ignorar.map(normalize));
      const names = input.getValue().split(",").map((x) => x.trim()).filter((x) => {
        const n = normalize(x);
        return n && !have.has(n) && have.add(n);
      });
      if (names.length) {
        s.ignorar.push(...names);
        plugin.save();
      }
      this.display();
    };
    new Setting(containerEl)
      .setName("Adicionar propriedade")
      .addText((t) => {
        input = t;
        t.setPlaceholder("nome da propriedade");
        t.inputEl.addEventListener("keydown", (e) => {
          if (e.key === "Enter" && !e.isComposing) add();
        });
      })
      .addButton((b) => b.setButtonText("Adicionar").setCta().onClick(add));

    for (const nome of s.ignorar) {
      new Setting(containerEl).setName(nome).addExtraButton((b) => b
        .setIcon("trash-2")
        .setTooltip("Remover " + nome)
        .onClick(() => {
          s.ignorar = s.ignorar.filter((x) => x !== nome);
          plugin.save();
          this.display();
        }));
    }
  }
}

module.exports = NumerosPtBr;
module.exports.formatNumber = formatNumber;
module.exports.formatText = formatText;
module.exports.loadSettings = loadSettings;
