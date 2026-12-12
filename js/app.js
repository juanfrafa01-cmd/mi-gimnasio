/**
 * js/app.js — Capa de presentación para "Mi Gimnasio / IronTrack B2B2C"
 *
 * Incluye las dos interfaces completas:
 * 1. Interfaz de Teléfono (Mobile-First 390px en modo oscuro de alto contraste para el Alumno).
 * 2. Interfaz de PC / Escritorio (Widescreen Dashboard & CRM Clínico en modo claro para el Profesor,
 *    y versión PC Widescreen para el Alumno).
 * 3. Modo Pantalla Dividida (Split) para ver el Teléfono del Alumno y la PC del Profesor sincronizados en vivo.
 *
 * Reglas de oro:
 * - Cuentas nuevas inician sin rutinas ni entrenamientos precargados (100% limpias), pero cuentan con el
 *   catálogo completo de 28 ejercicios estandarizados de gimnasio al pulsar "+".
 * - Todos los cálculos provienen de Engine.compute...().
 * - Toda mutación pasa por Store.commit(...) o Store.commitForUser(...).
 * - Todo texto de usuario se escapa con h() antes de inyectarse en innerHTML.
 * - Eventos manejados exclusivamente por delegación data-action="...".
 */

(function () {
  'use strict';

  const APP_VERSION = '3.20.0';

  /** Número válido o valor por defecto (a diferencia de `|| def`, respeta el 0: RIR 0 = serie al fallo). */
  const numOr = (v, def) => (Number.isFinite(v) ? v : def);

  function getAutoLayoutMode() {
    const user = Store.user;
    if (!user) return 'auth';
    if (user.esDocente && user.vistaActiva === 'docente') {
      return window.innerWidth >= 960 ? 'pc-docente' : 'phone-docente';
    }
    return window.innerWidth >= 960 ? 'pc-alumno' : 'phone-alumno';
  }

  function isDocenteView() {
    return layoutMode === 'phone-docente' || layoutMode === 'pc-docente';
  }

  // Modo de visualización en pantalla adaptado estrictamente según dispositivo
  let accionEnCurso = false; // true mientras corre una acción del usuario (ver Store.subscribe)
  let renderPendiente = false; // hay un redibujado en espera (se estaba escribiendo o arrastrando)
  let dragState = null; // arrastre en curso (ver sección 10c)
  let layoutMode = getAutoLayoutMode();
  let activeTab = 'hoy'; // 'hoy' | 'rutinas' | 'historico' | 'salud' | 'evolucion' | 'ajustes'
  let activeModal = null; // null | { type, ... }
  let previousModal = null; // Para volver al modal anterior al cerrar el visor de ejercicio
  let draftSugerenciaCapturas = [];
  let draftSugerenciaTexto = '';
  let draftSugerenciaCategoria = 'idea';
  let isDictatingSugerencia = false;
  let activeSpeechRecognition = null;

  // Estado para edición simplificada, buzón de sugerencias, rutinas y vista de histórico
  let editingEjercicios = new Set();
  let historialBusqueda = '';
  let expandedHistorialEjIds = new Set();
  let historicoModo = 'clases'; // 'clases' | 'ejercicios' | 'evolucion'
  let evolucionEjercicioId = null;
  let evolucionPeriodoDias = 30;
  let evolucionMetric = '1rm'; // '1rm' | 'peso' | 'volumen'
  let evolucionMatiz = 'rpe'; // 'rpe' | 'reps'
  let evolucionEjFiltro = '';
  let rutinasSubTab = 'rutinas'; // 'rutinas' | 'catalogo'
  let showPhotoOptions = false;
  let isSaludLogsOpen = false;
  let isSaludFotosOpen = false;
  let isSaludFormOpen = false;
  let isEditingSaludHoy = false;
  let skipNextSaludCapture = false;
  let saludCalYear = new Date().getFullYear();
  let saludCalMonth = new Date().getMonth() + 1;
  let lastRenderedModalType = null;
  let resetPickerScroll = false;
  let adminEjPropuestos = [];
  let adminEjPropuestosLoaded = false;

  // Estado persistente de formularios de Salud y Ficha Física para que guardar uno NUNCA modifique ni reinicie el otro
  let draftReadiness = {
    userKey: null,
    fecha: Engine.todayISO(),
    estadoGeneral: 'Bien',
    energia: '4',
    estres: '1',
    sueno: '5',
    alimentacion: '5',
    zonaDolor: '',
    observacionAlumno: ''
  };

  let isPerfilOpen = false;

  let draftPerfil = {
    userKey: null,
    edad: '',
    pesoKg: '',
    alturaCm: '',
    diasSemana: [],
    horarioHabitual: '19:00',
    lesiones: '',
    objetivoCorto: ''
  };

  const ESTADOS_READINESS_LABELS = new Set(['Excelente', 'Con energía', 'Normal', 'Cansado', 'Con molestia', 'Bien']);

  function limpiarObsRedundante(obs, estadoGen) {
    const t = String(obs || '').trim();
    if (!t) return '';
    if (estadoGen && t === String(estadoGen).trim()) return '';
    if (ESTADOS_READINESS_LABELS.has(t)) return '';
    return t;
  }

  function resetDraftReadinessParaFecha(state, fechaISO, uKey, opts = {}) {
    const limpiarComentario = Boolean(opts.limpiarComentario);
    const logs = (state && Array.isArray(state.readinessLogs)) ? state.readinessLogs : [];
    const logDia = logs.find(r => r.fecha === fechaISO && !r.deleted) || null;
    if (logDia) {
      draftReadiness = {
        userKey: uKey,
        fecha: fechaISO,
        estadoGeneral: logDia.estadoGeneral || 'Con energía',
        energia: String(logDia.energia || 4),
        estres: String(logDia.estres || 1),
        sueno: String(logDia.sueno || 5),
        alimentacion: String(logDia.alimentacion || 5),
        zonaDolor: limpiarComentario ? '' : (logDia.zonaDolor || ''),
        observacionAlumno: limpiarComentario ? '' : limpiarObsRedundante(logDia.observacionAlumno, logDia.estadoGeneral)
      };
      return;
    }
    draftReadiness = {
      userKey: uKey,
      fecha: fechaISO,
      estadoGeneral: 'Con energía',
      energia: '4',
      estres: '1',
      sueno: '5',
      alimentacion: '5',
      zonaDolor: '',
      observacionAlumno: ''
    };
  }

  function syncSaludDraftsWithState(state, userOrForce) {
    const force = userOrForce === true;
    const uObj = (userOrForce && typeof userOrForce === 'object') ? userOrForce : Store.user;
    const uKey = uObj ? uObj.username : 'anon';
    const p = (state && state.perfil) || {};
    const hoyISO = Engine.todayISO();

    if (force || draftReadiness.userKey !== uKey) {
      resetDraftReadinessParaFecha(state, hoyISO, uKey);
    }

    if (force || draftPerfil.userKey !== uKey) {
      draftPerfil = {
        userKey: uKey,
        edad: p.edad != null ? String(p.edad) : '',
        pesoKg: p.pesoKg != null ? String(p.pesoKg) : '',
        alturaCm: p.alturaCm != null ? String(p.alturaCm) : '',
        diasSemana: Array.isArray(p.diasSemana) ? [...p.diasSemana] : [],
        horarioHabitual: p.horarioHabitual || '19:00',
        lesiones: p.lesiones || '',
        objetivoCorto: p.objetivoCorto || ''
      };
    }
  }

  function captureSaludDraftsFromDOM() {
    const rdFecha = document.getElementById('rd-fecha');
    const rdDolor = document.getElementById('rd-dolor');
    const rdObs = document.getElementById('rd-obs');
    const stepDolor = document.getElementById('step-psico-dolor');
    const stepObs = document.getElementById('step-psico-obs');

    if (rdFecha && rdFecha.value) draftReadiness.fecha = rdFecha.value;
    if (rdDolor) draftReadiness.zonaDolor = rdDolor.value.trim();
    if (rdObs) draftReadiness.observacionAlumno = rdObs.value.trim();
    if (stepDolor) draftReadiness.zonaDolor = stepDolor.value.trim();
    if (stepObs) draftReadiness.observacionAlumno = stepObs.value.trim();

    const pfEdad = document.getElementById('pf-edad');
    const pfPeso = document.getElementById('pf-peso');
    const pfAltura = document.getElementById('pf-altura');
    const pfHorario = document.getElementById('pf-horario');
    const pfLesiones = document.getElementById('pf-lesiones');
    const pfObjetivo = document.getElementById('pf-objetivo');

    if (pfEdad) draftPerfil.edad = pfEdad.value;
    if (pfPeso) draftPerfil.pesoKg = pfPeso.value;
    if (pfAltura) draftPerfil.alturaCm = pfAltura.value;
    if (pfHorario) draftPerfil.horarioHabitual = pfHorario.value;
    if (pfLesiones) draftPerfil.lesiones = pfLesiones.value;
    if (pfObjetivo) draftPerfil.objetivoCorto = pfObjetivo.value;
    // NOTA: draftPerfil.diasSemana se gestiona exclusivamente por toggle-perfil-dia
    // para evitar que el re-renderizado sobreescriba los clics del usuario.
  }

  // Selector de Tema: Modo Oscuro / Modo Claro / Sistema
  function renderThemeSelector() {
    const current = Store.getThemePreference ? Store.getThemePreference() : 'dark';
    return `
      <div class="theme-selector-group">
        <span class="theme-selector-label">Tema de Interfaz</span>
        <div class="theme-chips">
          <button type="button" class="theme-chip ${current === 'dark' ? 'active' : ''}" data-action="set-theme-pref" data-theme-val="dark" title="Modo Oscuro (Zinc / Negro)">
            Oscuro
          </button>
          <button type="button" class="theme-chip ${current === 'light' ? 'active' : ''}" data-action="set-theme-pref" data-theme-val="light" title="Modo Claro (Clínico)">
            Claro
          </button>
          <button type="button" class="theme-chip ${current === 'system' ? 'active' : ''}" data-action="set-theme-pref" data-theme-val="system" title="Automático según el sistema">
            Sistema
          </button>
        </div>
      </div>
    `;
  }

  // Estado temporal para el constructor de rutinas y selector de catálogo
  let draftRutina = {
    id: null,
    targetUsername: null,
    nombre: '',
    dias: ['Lunes', 'Miércoles', 'Viernes'],
    horario: '19:00',
    ejercicios: []
  };

  // Estado temporal para armar una rutina AMRAP (rutina dentro del día con múltiples ejercicios y tiempo)
  let draftAmrap = {
    nombre: 'Rutina AMRAP del Día',
    tiempoTrabajoSeg: 40,
    tiempoDescansoSeg: 20,
    rondasObjetivo: 4,
    ejercicios: [
      { ejercicioId: 'ej-amrap-kb-swing', nombre: 'Kettlebell Swing (Balanceo con Pesa Rusa - AMRAP)', repsObjetivo: '15 reps' },
      { ejercicioId: 'ej-amrap-thrusters', nombre: 'Thrusters con Mancuernas o Barra (AMRAP)', repsObjetivo: '12 reps' },
      { ejercicioId: 'ej-amrap-burpees', nombre: 'Burpees Atléticos Completos (AMRAP)', repsObjetivo: '10 reps' }
    ]
  };

  let catalogoFiltroGrupo = 'todos';
  let catalogoBusqueda = '';
  let activeGifPreviewId = null;
  let lastRenderViewKey = '';

  // Estado del panel del Profesor (alumno seleccionado actualmente)
  let selectedAlumnoUsername = null;
  let docenteSubTab = 'sesion'; // 'sesion' | 'evolutivo' | 'seguimiento'
  let docenteSyncStatus = '';
  let docenteEjHistFiltro = '';
  let docenteShowRutinasBase = false;

  // Apariencia: presets de acento, color de fondo (por tema) y estilo de fondo
  const ACCENT_PRESETS = [
    { color: '#3B82F6', nombre: 'Azul' },
    { color: '#6366F1', nombre: 'Índigo' },
    { color: '#8B5CF6', nombre: 'Violeta' },
    { color: '#EC4899', nombre: 'Rosa' },
    { color: '#EF4444', nombre: 'Rojo' },
    { color: '#F97316', nombre: 'Naranja' },
    { color: '#F59E0B', nombre: 'Ámbar' },
    { color: '#A3E635', nombre: 'Lima' },
    { color: '#22C55E', nombre: 'Verde' },
    { color: '#14B8A6', nombre: 'Turquesa' }
  ];
  const BG_COLOR_PRESETS = {
    dark: [
      { color: '', muestra: '#0B0B0D', nombre: 'Grafito' },
      { color: '#000000', muestra: '#000000', nombre: 'Negro' },
      { color: '#070B14', muestra: '#070B14', nombre: 'Noche' },
      { color: '#07110C', muestra: '#07110C', nombre: 'Bosque' },
      { color: '#14080B', muestra: '#14080B', nombre: 'Vino' },
      { color: '#15171C', muestra: '#15171C', nombre: 'Pizarra' }
    ],
    light: [
      { color: '', muestra: '#F4F4F6', nombre: 'Niebla' },
      { color: '#FFFFFF', muestra: '#FFFFFF', nombre: 'Blanco' },
      { color: '#F5F0E6', muestra: '#F5F0E6', nombre: 'Arena' },
      { color: '#EDF2FA', muestra: '#EDF2FA', nombre: 'Cielo' },
      { color: '#ECF5EF', muestra: '#ECF5EF', nombre: 'Menta' },
      { color: '#F8EEF1', muestra: '#F8EEF1', nombre: 'Rosado' }
    ]
  };
  const BG_PATTERNS = [
    { id: 'none', nombre: 'Liso' },
    { id: 'aurora', nombre: 'Aurora' },
    { id: 'grid', nombre: 'Cuadrícula' },
    { id: 'dots', nombre: 'Puntos' },
    { id: 'hex', nombre: 'Panal' },
    { id: 'pesas', nombre: 'Discos' }
  ];

  function getEffectiveTheme() {
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  }

  /** Avatar del usuario: foto si cargó una, o iniciales sobre el color principal. */
  function renderAvatar(user, state, size = 40, extraClass = '') {
    const perfil = (state && state.perfil) || {};
    const nombre = (user && (user.displayName || user.username)) || '';
    const style = `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.38)}px;`;
    if (perfil.avatar) {
      return `<span class="avatar ${extraClass}" style="${style}"><img src="${h(perfil.avatar)}" alt=""></span>`;
    }
    return `<span class="avatar avatar-initials ${extraClass}" style="${style}" aria-hidden="true">${h(Engine.inicialesDe(nombre))}</span>`;
  }

  /** Nombre corto para saludar: "Juan (Alumno)" -> "Juan". */
  function nombreCorto(user) {
    const base = String((user && (user.displayName || user.username)) || '').replace(/\([^)]*\)/g, ' ').trim();
    return base.split(/\s+/)[0] || 'atleta';
  }

  function fechaLarga(iso) {
    try {
      const d = new Date(iso + 'T12:00:00');
      const txt = d.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'short' }).replace('.', '');
      return txt.charAt(0).toUpperCase() + txt.slice(1);
    } catch (_) {
      return iso;
    }
  }

  /** Tira de la semana (L a D) con los días entrenados y el día de hoy. */
  function renderSemanaStrip(state) {
    const sem = Engine.computeSemanaActual(state);
    const celdas = sem.dias.map(d =>
      `<div class="semana-dia ${d.hecho ? 'hecho' : ''} ${d.esHoy ? 'hoy' : ''}"><span>${d.letra}</span><i>${d.hecho ? renderIcon('check') : ''}</i></div>`
    ).join('');
    return { html: `<div class="semana-strip" aria-label="Días entrenados esta semana">${celdas}</div>`, hechos: sem.hechos, metaSemana: sem.metaSemana };
  }

  /** Panel de apariencia: tema, color principal, color y estilo de fondo, foto propia. */
  function renderAppearancePanel() {
    const pref = Store.getAestheticPreference();
    const themePref = Store.getThemePreference ? Store.getThemePreference() : 'dark';
    const theme = getEffectiveTheme();
    const bgActual = theme === 'light' ? pref.bgColorLight : pref.bgColorDark;
    const bgPresets = BG_COLOR_PRESETS[theme];
    const accentEsPreset = ACCENT_PRESETS.some(a => a.color.toLowerCase() === pref.accentColor.toLowerCase());
    const bgEsPreset = bgPresets.some(b => b.color.toLowerCase() === (bgActual || '').toLowerCase());
    const hayFoto = Boolean(Store.getBackgroundPhoto());

    return `
      <div class="appearance">
        <section class="appearance-group">
          <span class="appearance-label">Tema</span>
          <div class="seg">
            ${[['dark', 'Oscuro'], ['light', 'Claro'], ['system', 'Automático']].map(([val, label]) => `
              <button type="button" class="seg-btn ${themePref === val ? 'active' : ''}" data-action="set-theme-pref" data-theme-val="${val}">${label}</button>
            `).join('')}
          </div>
        </section>

        <section class="appearance-group">
          <span class="appearance-label">Color principal</span>
          <div class="swatch-row">
            ${ACCENT_PRESETS.map(a => `
              <button type="button" class="swatch ${pref.accentColor.toLowerCase() === a.color.toLowerCase() ? 'active' : ''}" data-action="set-aesthetic-accent" data-color="${a.color}" style="--sw:${a.color};" title="${a.nombre}" aria-label="${a.nombre}"></button>
            `).join('')}
            <label class="swatch swatch-custom ${accentEsPreset ? '' : 'active'}" style="--sw:${accentEsPreset ? 'transparent' : h(pref.accentColor)};" title="Elegir otro color">
              ${accentEsPreset ? renderIcon('plus') : ''}
              <input type="color" value="${h(pref.accentColor)}" data-change="pick-accent-color" aria-label="Elegir color principal">
            </label>
          </div>
        </section>

        <section class="appearance-group">
          <span class="appearance-label">Color de fondo</span>
          <div class="swatch-row">
            ${bgPresets.map(b => `
              <button type="button" class="swatch swatch-bg ${(bgActual || '').toLowerCase() === b.color.toLowerCase() ? 'active' : ''}" data-action="set-aesthetic-bgcolor" data-color="${b.color}" style="--sw:${b.muestra};" title="${b.nombre}" aria-label="${b.nombre}"></button>
            `).join('')}
            <label class="swatch swatch-bg swatch-custom ${bgEsPreset ? '' : 'active'}" style="--sw:${bgEsPreset ? 'transparent' : h(bgActual)};" title="Elegir otro color de fondo">
              ${bgEsPreset ? renderIcon('plus') : ''}
              <input type="color" value="${h(bgActual || bgPresets[0].muestra)}" data-change="pick-bg-color" aria-label="Elegir color de fondo">
            </label>
          </div>
        </section>

        <section class="appearance-group">
          <span class="appearance-label">Estilo de fondo</span>
          <div class="bgstyle-grid">
            ${BG_PATTERNS.map(pt => `
              <button type="button" class="bgstyle ${pref.bgPattern === pt.id ? 'active' : ''}" data-action="set-aesthetic-pattern" data-pattern="${pt.id}">
                <span class="bgstyle-preview" data-preview="${pt.id}"></span>
                <span>${pt.nombre}</span>
              </button>
            `).join('')}
            <label class="bgstyle ${pref.bgPattern === 'foto' ? 'active' : ''}">
              <span class="bgstyle-preview" data-preview="foto" ${hayFoto ? `style="background-image:url('${Store.getBackgroundPhoto()}')"` : ''}>${hayFoto ? '' : renderIcon('camera')}</span>
              <span>${hayFoto ? 'Tu foto' : 'Foto'}</span>
              <input type="file" accept="image/*" data-change="upload-bg-photo" hidden>
            </label>
          </div>
          ${pref.bgPattern === 'foto' && hayFoto ? `
            <div class="range-row">
              <span>Atenuar foto</span>
              <input type="range" min="0" max="85" step="5" value="${pref.bgDim}" data-change="set-bg-dim" data-live="set-bg-dim" aria-label="Atenuar foto de fondo">
              <button type="button" class="btn-link" data-action="remove-bg-photo">Quitar</button>
            </div>
          ` : (hayFoto ? `
            <div class="range-row">
              <button type="button" class="btn-link" data-action="set-aesthetic-pattern" data-pattern="foto">Usar mi foto</button>
              <button type="button" class="btn-link" data-action="remove-bg-photo">Quitar foto</button>
            </div>
          ` : '')}
        </section>

        <button type="button" class="btn-link appearance-reset" data-action="reset-aesthetic-pref">Restablecer apariencia</button>
      </div>
    `;
  }

  const DIAS_SEMANA = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
  const GRUPOS_CATALOGO = ['todos', 'activacion', 'movilidad', 'pecho', 'espalda', 'piernas', 'hombros', 'brazos', 'core', 'amrap'];

  // ==========================================
  // SISTEMA DE ÍCONOS MONOCROMÁTICOS (ZINC-400 -> AZUL #2563EB)
  // ==========================================
  function renderIcon(name) {
    const svgs = {
      bolt: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>',
      clipboard: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path><rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect></svg>',
      activity: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline></svg>',
      chart: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line></svg>',
      settings: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>',
      bulb: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6"></path><path d="M10 22h4"></path><path d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14"></path></svg>',
      eye: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>',
      clock: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>',
      copy: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>',
      plus: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>',
      check: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>',
      x: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>',
      edit: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>',
      trash: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>',
      arrowLeft: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>',
      arrowRight: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="12 5 19 12 12 19"></polyline></svg>',
      repeat: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"></polyline><path d="M3 11V9a4 4 0 0 1 4-4h14"></path><polyline points="7 23 3 19 7 15"></polyline><path d="M21 13v2a4 4 0 0 1-4 4H3"></path></svg>',
      refresh: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>',
      download: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>',
      upload: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>',
      palette: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="6.5" r=".5"></circle><circle cx="17.5" cy="10.5" r=".5"></circle><circle cx="8.5" cy="7.5" r=".5"></circle><circle cx="6.5" cy="12.5" r=".5"></circle><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"></path></svg>',
      search: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>',
      calendar: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>',
      dumbbell: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 6.5h11"></path><path d="M6.5 17.5h11"></path><path d="M6 20v-2a6 6 0 1 1 12 0v2"></path><line x1="3" y1="10" x2="3" y2="14"></line><line x1="21" y1="10" x2="21" y2="14"></line><line x1="7" y1="7" x2="7" y2="17"></line><line x1="17" y1="7" x2="17" y2="17"></line></svg>',
      user: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>',
      mic: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg>',
      camera: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg>',
      share: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>',
      sliders: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"></line><line x1="4" y1="10" x2="4" y2="3"></line><line x1="12" y1="21" x2="12" y2="12"></line><line x1="12" y1="8" x2="12" y2="3"></line><line x1="20" y1="21" x2="20" y2="16"></line><line x1="20" y1="12" x2="20" y2="3"></line><line x1="1" y1="14" x2="7" y2="14"></line><line x1="9" y1="8" x2="15" y2="8"></line><line x1="17" y1="16" x2="23" y2="16"></line></svg>',
      chevronDown: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>',
      chevronUp: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"></polyline></svg>',
      play: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>',
      shield: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>',
      lock: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>'
    };
    return `<span class="ui-icon">${svgs[name] || svgs.bolt}</span>`;
  }

  // ==========================================
  // BRANDING FITNESS MINIAPP & SELLO © JF DEVELOPMENT
  // ==========================================
  function renderAppBrand(subtitle = '') {
    return `
      <div class="app-brand-wrapper">
        <svg class="app-logo-svg" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="4" y="4" width="92" height="92" rx="26" fill="var(--accent)"/>
          <rect x="19" y="37" width="9" height="26" rx="4" fill="var(--on-accent)"/>
          <rect x="30" y="29" width="9" height="42" rx="4" fill="var(--on-accent)"/>
          <rect x="39" y="46" width="22" height="8" rx="2" fill="var(--on-accent)"/>
          <rect x="61" y="29" width="9" height="42" rx="4" fill="var(--on-accent)"/>
          <rect x="72" y="37" width="9" height="26" rx="4" fill="var(--on-accent)"/>
        </svg>
        <div class="app-brand-text">
          <div class="app-brand-title">Fitness MiniApp</div>
          ${subtitle ? `<div class="app-brand-sub">${h(subtitle)}</div>` : ''}
        </div>
      </div>
    `;
  }

  function renderJFCopyrightSeal() {
    return `
      <div class="jf-copyright-seal">
        <span>© <strong>JF Development</strong> · Fitness MiniApp</span>
      </div>
    `;
  }

  // ==========================================
  // 1. UTILIDAD DE ESCAPE SEGURO h()
  // ==========================================
  function h(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ==========================================
  // 2. GENERADOR DE FOTOS CON MARCA DE AGUA (CANVAS)
  // ==========================================
  function formatFechaDMY(iso) {
    const clean = String(iso || '').slice(0, 10);
    const p = clean.split('-');
    return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : (iso || '');
  }

  function parseExifDateString(str) {
    const m = String(str || '').match(/^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2})/);
    if (!m) return null;
    return { fechaISO: `${m[1]}-${m[2]}-${m[3]}`, hora: `${m[4]}:${m[5]}`, fuente: 'exif' };
  }

  function readExifDateFromBuffer(buf) {
    try {
      const view = new DataView(buf);
      if (view.byteLength < 12 || view.getUint16(0, false) !== 0xFFD8) return null;
      let offset = 2;
      while (offset + 4 < view.byteLength) {
        const marker = view.getUint16(offset, false);
        offset += 2;
        if (marker === 0xFFE1) {
          const len = view.getUint16(offset, false);
          const hdrStart = offset + 2;
          if (hdrStart + 10 <= view.byteLength && view.getUint32(hdrStart, false) === 0x45786966) {
            const tiffStart = hdrStart + 6;
            const little = view.getUint16(tiffStart, false) === 0x4949;
            const getStr = (valOff, count) => {
              let out = '';
              for (let i = 0; i < count - 1 && tiffStart + valOff + i < view.byteLength; i++) {
                out += String.fromCharCode(view.getUint8(tiffStart + valOff + i));
              }
              return out;
            };
            const scanIfd = ifdRel => {
              const abs = tiffStart + ifdRel;
              if (abs + 2 > view.byteLength) return { date: null, exifOff: null };
              const entries = view.getUint16(abs, little);
              let fallbackDt = null;
              let exifOff = null;
              for (let i = 0; i < entries; i++) {
                const eOff = abs + 2 + i * 12;
                if (eOff + 12 > view.byteLength) break;
                const tag = view.getUint16(eOff, little);
                const count = view.getUint32(eOff + 4, little);
                const val = view.getUint32(eOff + 8, little);
                if (tag === 0x8769) exifOff = val;
                if (tag === 0x9003 || tag === 0x9004) {
                  const parsed = parseExifDateString(getStr(val, count));
                  if (parsed) return { date: parsed, exifOff };
                }
                if (tag === 0x0132 && !fallbackDt) {
                  fallbackDt = parseExifDateString(getStr(val, count));
                }
              }
              return { date: fallbackDt, exifOff };
            };
            const firstIfdRel = view.getUint32(tiffStart + 4, little);
            const r0 = scanIfd(firstIfdRel);
            if (r0.exifOff) {
              const rExif = scanIfd(r0.exifOff);
              if (rExif.date) return rExif.date;
            }
            if (r0.date) return r0.date;
          }
          offset += len;
        } else if ((marker & 0xFF00) !== 0xFF00) {
          break;
        } else {
          offset += view.getUint16(offset, false);
        }
      }
    } catch (_) {}
    return null;
  }

  /**
   * Obtiene la fecha/hora real en que se sacó la foto (EXIF DateTimeOriginal → lastModified local → fallback).
   */
  async function extractPhotoCaptureDate(file, fallbackISO) {
    if (file && typeof file.slice === 'function') {
      try {
        const slice = file.slice(0, 65536);
        if (typeof slice.arrayBuffer === 'function') {
          const buf = await slice.arrayBuffer();
          const exif = readExifDateFromBuffer(buf);
          if (exif) return exif;
        }
      } catch (_) {}
    }
    if (file && Number.isFinite(file.lastModified) && file.lastModified > 0) {
      const d = new Date(file.lastModified);
      const fechaISO = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const hora = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      return { fechaISO, hora, fuente: 'file' };
    }
    return { fechaISO: fallbackISO || Engine.todayISO(), hora: Engine.timeNow(), fuente: 'fallback' };
  }

  function generarImagenConMarcaDeAgua(file, fechaTexto, pesoKg, autorTexto, callback, options = {}) {
    const reader = new FileReader();
    reader.onload = function (ev) {
      const img = new Image();
      img.onload = function () {
        const canvas = document.createElement('canvas');
        const maxW = 720;
        const scale = img.width > maxW ? maxW / img.width : 1;
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);

        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        // Banda inferior oscura translúcida para la marca de agua
        const bandH = Math.max(46, Math.round(canvas.height * 0.11));
        ctx.fillStyle = 'rgba(7, 9, 14, 0.80)';
        ctx.fillRect(0, canvas.height - bandH, canvas.width, bandH);

        const fechaLegible = formatFechaDMY(fechaTexto);
        const horaStr = options.hora ? ` · ${options.hora}` : '';
        const pesoStr = pesoKg ? ` · ${pesoKg} kg` : '';
        const soloLocalTag = options.soloLocalLabel !== false ? ' · Solo local' : ` · ${autorTexto || 'Alumno'}`;

        ctx.fillStyle = '#38bdf8';
        ctx.font = `bold ${Math.max(13, Math.round(bandH * 0.36))}px monospace`;
        const stamp = `${fechaLegible}${horaStr}${pesoStr}${soloLocalTag}`;
        ctx.fillText(stamp, 14, canvas.height - Math.round(bandH * 0.34));

        callback(canvas.toDataURL('image/jpeg', 0.78));
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  function renderLocalPhotoBox(fotosDeFecha = [], { fecha, origin = 'salud', compact = false } = {}) {
    const fechaISO = fecha || Engine.todayISO();
    const list = Array.isArray(fotosDeFecha) ? fotosDeFecha : [];
    return `
      <div class="local-photo-box ${compact ? 'compact' : ''}">
        <div class="local-photo-top">
          <label class="btn-secondary local-photo-btn">
            ${renderIcon('camera')}
            <span>${list.length > 0 ? 'Agregar otra foto (con fecha)' : 'Adjuntar foto con fecha'}</span>
            <input type="file" accept="image/*" hidden data-action="upload-local-checkin-photo" data-origin="${h(origin)}" data-fecha="${h(fechaISO)}">
          </label>
        </div>
        ${list.length > 0 ? `
          <div class="local-photo-thumbs">
            ${list.map(f => `
              <div class="local-thumb-wrap">
                <button type="button" class="local-thumb-btn" data-action="view-local-photo" data-foto-id="${h(f.id)}" title="Ver foto (${h(formatFechaDMY(f.fecha))})">
                  <img src="${f.dataUrl}" alt="Foto privada del ${h(formatFechaDMY(f.fecha))}" />
                  <span>${h(formatFechaDMY(f.fecha))}</span>
                </button>
                <button type="button" class="local-thumb-del" data-action="delete-local-photo" data-foto-id="${h(f.id)}" aria-label="Borrar foto">${renderIcon('x')}</button>
              </div>
            `).join('')}
          </div>
        ` : ''}
        <p class="local-privacy-note">
          ${renderIcon('lock')}
          <span><strong>Privada y 100% local:</strong> se guarda solo en tu teléfono, únicamente vos podés verla y nunca se envía a servidores ni a terceros.</span>
        </p>
      </div>
    `;
  }

  // ==========================================
  // 3. TOASTS CON ACCIÓN "DESHACER"
  // ==========================================
  function showToast(mensaje, options = {}) {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = 'toast';

    let html = `<span>${h(mensaje)}</span>`;
    if (options.action && typeof options.fn === 'function') {
      html += `<button type="button" class="toast-action-btn" data-action="toast-undo">${h(options.action)}</button>`;
    }
    toast.innerHTML = html;

    if (options.action && typeof options.fn === 'function') {
      const btn = toast.querySelector('[data-action="toast-undo"]');
      if (btn) {
        btn.addEventListener('click', e => {
          e.stopPropagation();
          options.fn();
          toast.remove();
        });
      }
    }

    container.appendChild(toast);
    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, options.duration || 4000);
  }

  // ==========================================
  // 4. GRÁFICO SVG DE EVOLUCIÓN HISTÓRICA (1RM vs ESTRÉS/SALUD)
  // ==========================================
  function renderGraficoEvolucionSVG(state, theme = null) {
    const activeTheme = theme || ((typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme')) || 'dark');
    const puntos = Engine.computeEvolucionHistorica(state);

    if (puntos.length === 0) {
      return `
        <div style="padding: 20px; text-align: center; border: 1px dashed var(--border-subtle); border-radius: var(--radius-md); color: var(--text-dim); font-size: 13px;">
          Todavía no hay registros históricos.<br>
          A medida que guardes tus series o tu estado psicofísico diario, acá vas a ver la curva evolutiva de Fuerza (1RM) y Bienestar.
        </div>
      `;
    }

    const width = 560;
    const height = 210;
    const padL = 44;
    const padR = 40;
    const padT = 26;
    const padB = 34;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const valoresRM = puntos.map(p => p.max1RM || 0);
    const minRM = Math.max(0, Math.min(...valoresRM) - 5);
    const maxRM = Math.max(50, Math.max(...valoresRM) + 10);

    const getX = idx =>
      puntos.length === 1 ? padL + plotW / 2 : padL + (idx / (puntos.length - 1)) * plotW;
    const getYRM = val =>
      padT + plotH - ((val - minRM) / Math.max(1, maxRM - minRM)) * plotH;
    const getYEstres = est => padT + plotH - (((est || 3) - 1) / 4) * plotH;

    const rmPolyline = puntos.map((p, i) => `${getX(i)},${getYRM(p.max1RM)}`).join(' ');
    const estresPolyline = puntos.map((p, i) => `${getX(i)},${getYEstres(p.estres)}`).join(' ');

    const colorRM = activeTheme === 'light' ? '#2563eb' : '#38bdf8';
    const colorEstres = '#ef4444';
    const colorGrid = activeTheme === 'light' ? '#e2e8f0' : '#27272a';
    const colorText = activeTheme === 'light' ? '#475569' : '#a1a1aa';

    return `
      <div style="width: 100%; overflow-x: auto;">
        <div style="display: flex; justify-content: space-between; align-items: center; font-size: 12px; margin-bottom: 8px; flex-wrap: wrap; gap: 8px;">
          <div style="display: flex; gap: 16px;">
            <span style="color: ${colorRM}; font-weight: 800;">● Fuerza 1RM Estimado (kg)</span>
            <span style="color: ${colorEstres}; font-weight: 800;">--- Nivel de Estrés Diario (1-5)</span>
          </div>
          <span style="color: ${colorText}; font-size: 11px;">Fórmula Epley · Evolución Temporal</span>
        </div>
        <svg viewBox="0 0 ${width} ${height}" style="width: 100%; height: auto; display: block;">
          ${[0, 0.5, 1].map(ratio => {
            const y = padT + ratio * plotH;
            const labelRM = Math.round(maxRM - ratio * (maxRM - minRM));
            const labelEst = Math.round(5 - ratio * 4);
            return `
              <line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="${colorGrid}" stroke-dasharray="4 4" />
              <text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="${colorText}">${labelRM}kg</text>
              <text x="${width - padR + 6}" y="${y + 4}" text-anchor="start" font-size="10" fill="${colorEstres}">E:${labelEst}</text>
            `;
          }).join('')}
          ${puntos.length > 1 ? `
            <polyline fill="none" stroke="${colorEstres}" stroke-width="2" stroke-dasharray="5 4" points="${estresPolyline}" />
            <polyline fill="none" stroke="${colorRM}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="${rmPolyline}" />
          ` : ''}
          ${puntos.map((p, i) => {
            const cx = getX(i);
            const cyRM = getYRM(p.max1RM);
            const cyEst = getYEstres(p.estres);
            return `
              <circle cx="${cx}" cy="${cyEst}" r="4" fill="${colorEstres}" />
              <circle cx="${cx}" cy="${cyRM}" r="5.5" fill="${theme === 'light' ? '#fff' : '#07090e'}" stroke="${colorRM}" stroke-width="2.5" />
              <text x="${cx}" y="${cyRM - 9}" text-anchor="middle" font-size="10" font-weight="800" fill="${theme === 'light' ? '#0f172a' : '#f8fafc'}">${p.max1RM > 0 ? p.max1RM + 'kg' : ''}</text>
              <text x="${cx}" y="${height - 10}" text-anchor="middle" font-size="10" fill="${colorText}">${h(p.fecha.slice(5))}</text>
            `;
          }).join('')}
        </svg>
      </div>
    `;
  }

  // ==========================================
  // 5. PANTALLA DE BIENVENIDA / LOGIN / REGISTRO LIMPIO
  // ==========================================
  function renderAuthView() {
    return `
      <div class="auth-screen">
        <div class="auth-card">
          <div class="auth-brand">
            <svg class="auth-logo" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
              <rect x="4" y="4" width="92" height="92" rx="26" fill="var(--accent)"/>
              <rect x="19" y="37" width="9" height="26" rx="4" fill="var(--on-accent)"/>
              <rect x="30" y="29" width="9" height="42" rx="4" fill="var(--on-accent)"/>
              <rect x="39" y="46" width="22" height="8" rx="2" fill="var(--on-accent)"/>
              <rect x="61" y="29" width="9" height="42" rx="4" fill="var(--on-accent)"/>
              <rect x="72" y="37" width="9" height="26" rx="4" fill="var(--on-accent)"/>
            </svg>
            <h1 class="auth-title">Fitness MiniApp</h1>
            <p class="auth-sub">Tu entrenamiento, serie por serie.</p>
          </div>

          <form data-action="submit-login" class="auth-form">
            <div class="form-group">
              <label class="form-label" for="login-username">Usuario</label>
              <input type="text" id="login-username" class="form-input" placeholder="Tu usuario" required autocomplete="username" autocapitalize="none">
            </div>
            <div class="form-group">
              <label class="form-label" for="login-pin">Contraseña o PIN</label>
              <input type="password" id="login-pin" class="form-input" placeholder="Tu contraseña" required autocomplete="current-password">
            </div>
            <button type="submit" class="btn-primary btn-lg">Ingresar</button>
            <button type="button" class="btn-ghost" data-action="login-biometrics">
              ${renderIcon('shield')} Usar Face ID o huella
            </button>
          </form>

          <div class="auth-divider"><span>¿Primera vez?</span></div>

          <button type="button" class="btn-secondary btn-lg" data-action="open-register-modal">Crear cuenta</button>

          <div class="auth-demo">
            <span>Probar sin cuenta:</span>
            <button type="button" class="btn-link" data-action="quick-demo-login" data-username="juan" data-mode="phone-alumno">alumno</button>
            <span>·</span>
            <button type="button" class="btn-link" data-action="quick-demo-login" data-username="profe" data-mode="pc-profesor">profesor</button>
          </div>
        </div>
        <p class="auth-foot">
          © JF Development · v${APP_VERSION} ·
          <button type="button" class="btn-link" data-action="open-legales-modal" style="font-size: 11px;">Bases, Privacidad y Aviso Médico</button>
        </p>
      </div>
    `;
  }

  // ==========================================
  // 6. SUB-VISTAS DEL ALUMNO (FUNCIONAN EN MÓVIL Y EN PC)
  // ==========================================

  // Helper para renderizar Bloque A, Bloque B o Cierre dentro de la sesión single-page
  function renderBloqueEntrenamientoStep(state, entActivo, cfg, bloqueKey, listaEjercicios, seriesEntreno) {
    const esBloqueCierre = bloqueKey === 'cierre';
    const bloqueCfg = esBloqueCierre
      ? { modalidad: 'horizontal', rondasObjetivo: 3 }
      : (cfg[bloqueKey] || { modalidad: 'horizontal', rondasObjetivo: 3 });
    const modalidad = esBloqueCierre ? 'horizontal' : (bloqueCfg.modalidad || 'horizontal');
    const esVertical = modalidad === 'vertical';
    const rondasObj = Number(bloqueCfg.rondasObjetivo) || 3;
    const ejIds = listaEjercicios.map(item => item.ejercicio.id);
    const progreso = Engine.computeBloqueProgreso(state, entActivo.id, ejIds, rondasObj);

    const catalogoCompleto = [...(state.ejercicios || []), ...(Engine.CATALOGO_EJERCICIOS || [])];
    const martilloEj = esBloqueCierre
      ? catalogoCompleto.find(e => !e.deleted && /martillo/i.test(e.nombre || ''))
      : null;
    const martilloYaAgregado = martilloEj && listaEjercicios.some(item => item.ejercicio.id === martilloEj.id);

    const prevStep = bloqueKey === 'A' ? 'rutina' : (bloqueKey === 'B' ? 'A' : 'B');
    const nextStep = bloqueKey === 'A' ? 'B' : (bloqueKey === 'B' ? 'cierre' : null);
    const prevLabel = bloqueKey === 'A' ? 'Entrada' : (bloqueKey === 'B' ? 'Fuerza A' : 'Fuerza B');
    const nextLabel = bloqueKey === 'A' ? 'Fuerza B' : 'Cierre';
    const tituloBloque = esBloqueCierre ? 'Cierre' : `Fuerza ${bloqueKey}`;

    return `
      <div class="block-bar">
        <div class="row-between">
          <span class="section-title">${tituloBloque}${esBloqueCierre ? ' <em>opcional</em>' : ''}</span>
          <div class="row-gap">
            <button type="button" class="btn-secondary btn-sm" data-action="open-catalog-picker" data-mode="workout" data-bloque="${bloqueKey}" data-filter-group="${esBloqueCierre ? 'brazos' : 'todos'}">
              ${renderIcon('plus')} Agregar
            </button>
            <button type="button" class="btn-link" data-action="open-create-custom-ejercicio" data-bloque="${bloqueKey}" data-grupo="${esBloqueCierre ? 'brazos' : 'pecho'}">Crear</button>
          </div>
        </div>

        ${!esBloqueCierre ? `
          <div class="seg seg-sm" title="Por ejercicio: todas las series de un ejercicio. Circuito: una serie de cada uno por vuelta.">
            <button type="button" class="seg-btn ${!esVertical ? 'active' : ''}" data-action="set-bloque-modalidad" data-bloque="${bloqueKey}" data-modalidad="horizontal">Por ejercicio</button>
            <button type="button" class="seg-btn ${esVertical ? 'active' : ''}" data-action="set-bloque-modalidad" data-bloque="${bloqueKey}" data-modalidad="vertical">Circuito</button>
          </div>

          ${esVertical ? `
            <div class="vertical-round-bar">
              <div style="display: flex; flex-direction: column;">
                <strong style="font-size: 12px; color: var(--accent-emerald);">
                  Vuelta ${progreso.rondaActual} de ${progreso.rondasObjetivo}
                </strong>
                <span style="font-size: 10.5px; color: var(--text-muted);">
                  ${progreso.vueltasCompletadas} completada${progreso.vueltasCompletadas === 1 ? '' : 's'}
                </span>
              </div>
              <div style="display: flex; align-items: center; gap: 4px;">
                ${[2, 3, 4, 5].map(r => `
                  <button type="button" class="badge ${rondasObj === r ? 'badge-emerald' : ''}" data-action="set-bloque-rondas" data-bloque="${bloqueKey}" data-rondas="${r}" style="cursor: pointer; padding: 4px 8px;">
                    ${r}v
                  </button>
                `).join('')}
              </div>
            </div>
          ` : ''}
        ` : ''}

        ${martilloEj && !martilloYaAgregado ? `
          <button type="button" class="btn-secondary btn-sm" data-action="quick-add-to-bloque" data-bloque="cierre" data-ejercicio-id="${h(martilloEj.id)}" style="width: 100% !important; min-height: 34px; font-size: 12px !important;">
            ${renderIcon('plus')} Sumar ${h(martilloEj.nombre)}
          </button>
        ` : ''}
      </div>

      <div class="onepage-scroll-list" data-drag-list="sesion">
        ${listaEjercicios.length === 0 ? `
          <div class="card" style="text-align: center; padding: 18px 14px;">
            <p style="font-size: 13px; font-weight: 700; color: var(--text-main);">
              Sin ejercicios en ${tituloBloque}.
            </p>
            <p style="font-size: 11.5px; color: var(--text-dim); margin-top: 2px;">
              ${esBloqueCierre
                ? 'Podés sumar un accesorio final o tocar Terminar.'
                : 'Tocá Agregar para elegir del catálogo, o Crear si no figura.'}
            </p>
          </div>
        ` : listaEjercicios.map((item, idx) => {
            const ej = item.ejercicio;
            const esBilateralManc = Engine.esMancuernaBilateral(ej);
            const media = Engine.resolveEjercicioMedia(ej);
            const seriesDelEj = seriesEntreno.filter(s => s.ejercicioId === ej.id);
            const prev = Engine.getUltimaSesionEjercicio(state, ej.id, entActivo.id);
            const prevFechaDM = prev && prev.fecha ? `${prev.fecha.slice(8, 10)}/${prev.fecha.slice(5, 7)}` : '';
            const sug = Engine.sugerirProgresion(state, ej.id, { excluirEntrenamientoId: entActivo.id, repsObjetivo: item.targetReps, seriesObjetivo: item.targetSets, equipo: ej.equipo });
            const ultimaHoy = seriesDelEj[seriesDelEj.length - 1];
            const defaultPeso = ultimaHoy
              ? ultimaHoy.pesoKg
              : (Number(item.pesoObjetivo) > 0 ? Number(item.pesoObjetivo) : (sug.pesoKg != null ? sug.pesoKg : (prev ? prev.mejor.pesoKg : 20)));
            const defaultReps = ultimaHoy ? ultimaHoy.reps : (sug.reps || (prev ? prev.mejor.reps : 10));
            const defaultSeriesCant = seriesDelEj.length > 0 ? seriesDelEj.length : (item.targetSets || ej.seriesSugeridas || 3);
            const defaultRpe = ultimaHoy && ultimaHoy.rpe != null
              ? String(ultimaHoy.rpe)
              : (item.rpeObjetivo != null ? String(item.rpeObjetivo) : '');
            const rpeOptsHtml = [['', '—'], ['6', '6'], ['6.5', '6.5'], ['7', '7'], ['7.5', '7.5'], ['8', '8'], ['8.5', '8.5'], ['9', '9'], ['9.5', '9.5'], ['10', '10']]
              .map(([val, lbl]) => `<option value="${val}" ${defaultRpe === val ? 'selected' : ''}>${lbl}</option>`)
              .join('');
            const yaGuardado = !esVertical && seriesDelEj.length > 0 && !editingEjercicios.has(ej.id);

            return `
              <div class="ej-step-card ${yaGuardado ? 'completo' : ''}" data-drag-id="${h(ej.id)}">
                <div class="ej-card-top">
                  <span class="drag-handle" data-drag-handle title="Mantené y arrastrá para ordenar" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span>
                  <div class="ej-thumb" data-action="view-ejercicio" data-ejercicio-id="${h(ej.id)}" title="Ver técnica de ${h(ej.nombre)}">
                    ${media.illustrationUrl ? `
                      <img class="ej-thumb-img" src="${h(media.illustrationUrl)}" alt="" loading="lazy">
                    ` : `
                      <div class="ej-thumb-fallback">${h((ej.nombre || 'EJ').slice(0, 2).toUpperCase())}</div>
                    `}
                  </div>
                  <div class="ej-info">
                    <h3 class="ej-title">${h(ej.nombre)}</h3>
                    <div class="ej-clase-anterior">
                      ${prev
                        ? `Última vez (${h(prevFechaDM)}): <strong>${h(prev.texto)}</strong>`
                        : `<span class="primera-vez">${h(ej.grupoMuscular || '')} · primera vez</span>`}
                    </div>
                    ${Number(item.pesoObjetivo) > 0 || item.rpeObjetivo != null ? `<small class="ej-objetivo-profe">Objetivo: ${item.targetSets}×${h(String(item.targetReps))}${Number(item.pesoObjetivo) > 0 ? ` · ${item.pesoObjetivo} kg` : ''}${item.rpeObjetivo != null ? ` · RPE ${item.rpeObjetivo}` : ''}</small>` : ''}
                    ${item.notaProfesor ? `<p class="ej-nota">${h(item.notaProfesor)}</p>` : ''}
                  </div>
                  <div class="ej-tools">
                    ${!esBloqueCierre ? `
                      <button type="button" class="btn-icon-action btn-move" data-action="move-ej-bloque" data-ejercicio-id="${h(ej.id)}" data-entrenamiento-id="${h(entActivo.id)}" data-target-bloque="${bloqueKey === 'A' ? 'B' : 'A'}" title="Pasar a Fuerza ${bloqueKey === 'A' ? 'B' : 'A'}">${bloqueKey === 'A' ? 'B' : 'A'}</button>
                    ` : ''}
                    <button type="button" class="btn-icon-action danger" data-action="delete-sesion-ej" data-ejercicio-id="${h(ej.id)}" data-entrenamiento-id="${h(entActivo.id)}" title="Quitar de hoy">${renderIcon('x')}</button>
                  </div>
                </div>

                ${esVertical ? `
                  <div style="display: flex; gap: 4px; flex-wrap: wrap; align-items: center;">
                    ${Array.from({ length: Math.max(rondasObj, seriesDelEj.length) }, (_, rIdx) => {
                      const sDone = seriesDelEj[rIdx];
                      return sDone
                        ? `<span class="badge badge-emerald" style="font-size: 10px; font-family: var(--font-mono);">V${rIdx + 1}: ${sDone.pesoKg}×${sDone.reps}${sDone.rpe ? ` · RPE ${sDone.rpe}` : ''}</span>`
                        : `<span class="badge" style="font-size: 10px; opacity: 0.65;">V${rIdx + 1}: pend.</span>`;
                    }).join('')}
                    ${seriesDelEj.length > 0 ? `
                      <button type="button" class="btn-link" data-action="delete-all-series-ej" data-ejercicio-id="${h(ej.id)}" data-entrenamiento-id="${h(entActivo.id)}" style="font-size: 10px; color: var(--accent-rose); padding: 0 4px;">
                        Borrar
                      </button>
                    ` : ''}
                  </div>

                  <div style="display: grid; grid-template-columns: 1fr 1fr 0.85fr auto; gap: 5px; align-items: end;">
                    <div class="ej-input-col">
                      <label class="ej-input-label" for="vert-peso-${bloqueKey}-${h(ej.id)}" title="${esBilateralManc ? 'Peso por mancuerna (se multiplica ×2 en el volumen)' : 'Peso total en kg'}">${esBilateralManc ? 'KG c/u' : 'KG'}</label>
                      <input type="text" id="vert-peso-${bloqueKey}-${h(ej.id)}" class="ej-val-input" value="${defaultPeso}" inputmode="decimal" autocomplete="off" data-select-on-focus="1">
                    </div>
                    <div class="ej-input-col">
                      <label class="ej-input-label" for="vert-reps-${bloqueKey}-${h(ej.id)}">REPES</label>
                      <input type="text" id="vert-reps-${bloqueKey}-${h(ej.id)}" class="ej-val-input" value="${defaultReps}" inputmode="numeric" autocomplete="off" data-select-on-focus="1">
                    </div>
                    <div class="ej-input-col">
                      <label class="ej-input-label" for="vert-rpe-${bloqueKey}-${h(ej.id)}">RPE</label>
                      <select id="vert-rpe-${bloqueKey}-${h(ej.id)}" class="ej-val-input ej-rpe-select">${rpeOptsHtml}</select>
                    </div>
                    <button type="button" class="btn-primary" data-action="save-serie-vertical" data-bloque="${bloqueKey}" data-ejercicio-id="${h(ej.id)}" data-entrenamiento-id="${h(entActivo.id)}" style="height: 40px; min-height: 40px; padding: 0 11px; width: auto; font-size: 12px !important;">
                      + V${seriesDelEj.length + 1}
                    </button>
                  </div>
                ` : `
                  ${yaGuardado ? `
                    <div class="ej-saved-box">
                      <div class="ej-saved-summary">
                        <span class="ej-saved-check">${renderIcon('check')}</span>
                        <div class="ej-saved-data">
                          <span class="ej-saved-chip" style="color: var(--accent-emerald);">Hoy: ${seriesDelEj.length} × ${ultimaHoy.pesoKg} kg${esBilateralManc ? ` c/u (${Math.round((Number(ultimaHoy.pesoKg) || 0) * 2 * 10) / 10} kg)` : ''}</span>
                          <span class="ej-saved-sep">·</span>
                          <span class="ej-saved-chip">${ultimaHoy.reps} reps</span>
                          ${ultimaHoy.rpe ? `<span class="ej-saved-sep">·</span><span class="ej-saved-chip">RPE ${ultimaHoy.rpe}</span>` : ''}
                        </div>
                      </div>
                      <div class="ej-saved-actions">
                        <button type="button" class="btn-sm btn-secondary" data-action="edit-saved-exercise" data-ejercicio-id="${h(ej.id)}" title="Editar">${renderIcon('edit')}</button>
                        <button type="button" class="btn-sm btn-secondary danger" data-action="delete-all-series-ej" data-ejercicio-id="${h(ej.id)}" data-entrenamiento-id="${h(entActivo.id)}" title="Borrar series">${renderIcon('x')}</button>
                      </div>
                    </div>
                  ` : `
                    <div class="ej-input-box">
                      <div class="ej-inputs-4col">
                        <div class="ej-input-col">
                          <label class="ej-input-label" for="bulk-peso-${h(ej.id)}" title="${esBilateralManc ? 'Peso por mancuerna (se multiplica ×2 en el volumen)' : 'Peso total en kg'}">${esBilateralManc ? 'KG c/u' : 'KG'}</label>
                          <input type="text" id="bulk-peso-${h(ej.id)}" class="ej-val-input" value="${defaultPeso}" inputmode="decimal" autocomplete="off" data-select-on-focus="1" placeholder="0">
                        </div>
                        <div class="ej-input-col">
                          <label class="ej-input-label" for="bulk-reps-${h(ej.id)}">REPES</label>
                          <input type="text" id="bulk-reps-${h(ej.id)}" class="ej-val-input" value="${defaultReps}" inputmode="numeric" autocomplete="off" data-select-on-focus="1" placeholder="10">
                        </div>
                        <div class="ej-input-col">
                          <label class="ej-input-label" for="bulk-series-${h(ej.id)}">SERIES</label>
                          <input type="text" id="bulk-series-${h(ej.id)}" class="ej-val-input" value="${defaultSeriesCant}" inputmode="numeric" autocomplete="off" data-select-on-focus="1">
                        </div>
                        <div class="ej-input-col">
                          <label class="ej-input-label" for="bulk-rpe-${h(ej.id)}">RPE</label>
                          <select id="bulk-rpe-${h(ej.id)}" class="ej-val-input ej-rpe-select">${rpeOptsHtml}</select>
                        </div>
                      </div>
                      <button type="button" class="btn-primary btn-save-bulk" data-action="save-ejercicio-completo" data-ejercicio-id="${h(ej.id)}" data-entrenamiento-id="${h(entActivo.id)}">
                        ${renderIcon('check')} Guardar
                      </button>
                    </div>
                  `}
                `}
              </div>
            `;
          }).join('')}
      </div>

      <div style="display: flex; flex-direction: column; gap: 6px; flex-shrink: 0;">
        ${esBloqueCierre ? `
          <button type="button" class="btn-link" data-action="save-today-as-routine" style="align-self: center;">Guardar lo de hoy como rutina</button>
        ` : ''}
        ${esVertical && listaEjercicios.length > 0 ? `
          <button type="button" class="btn-primary" data-action="complete-vuelta-vertical" data-bloque="${bloqueKey}" data-entrenamiento-id="${h(entActivo.id)}" style="background: var(--accent-emerald); min-height: 40px; font-size: 13px !important;">
            ${renderIcon('repeat')} Completar Vuelta #${progreso.vueltasCompletadas + 1} (1 serie c/u)
          </button>
        ` : ''}
        <div style="display: flex; gap: 8px;">
          <button type="button" class="btn-secondary" data-action="set-workout-step" data-step="${prevStep}" style="flex: 1;">
            ${renderIcon('arrowLeft')} ${prevLabel}
          </button>
          ${nextStep ? `
            <button type="button" class="btn-primary" data-action="set-workout-step" data-step="${nextStep}" style="flex: 1.6;">
              ${nextLabel} ${renderIcon('arrowRight')}
            </button>
          ` : `
            <button type="button" class="btn-primary" data-action="finish-workout" data-entrenamiento-id="${h(entActivo.id)}" style="flex: 1.6;">
              ${renderIcon('check')} Terminar sesión
            </button>
          `}
        </div>
      </div>
    `;
  }

  // 6.1 Pestaña HOY / ENTRENAR (Check-in Minimalista + Flujo Single-Page)
  function renderAlumnoHoySection(state, user) {
    const activoId = state.entrenamientoActivoId;
    const entActivo = activoId
      ? (state.entrenamientos || []).find(t => t.id === activoId && !t.deleted)
      : null;
    const rutinasActivas = (state.rutinas || []).filter(r => !r.deleted);
    const observacionesRecientes = (state.observaciones || []).filter(o => !o.deleted).slice(0, 1);
    const hoyISO = Engine.todayISO();
    const readinessHoy = (state.readinessLogs || []).find(r => r.fecha === hoyISO && !r.deleted);
    const checkinHoy = Engine.getCheckinGymHoy ? Engine.getCheckinGymHoy(state, hoyISO) : null;

    // SIN SESIÓN ABIERTA: VISTA SINGLE-PAGE CON CHECK-IN LIMPIO + RUTINAS
    if (!entActivo) {
      const hoyInfo = Engine.rutinaParaHoy(state);
      const tieneFicha = Boolean(state.perfil && state.perfil.diasSemana && state.perfil.diasSemana.length > 0);
      const rutinaHoy = hoyInfo.rutina;

      const ultimo = Engine.ultimoEntrenamiento(state);
      const semana = renderSemanaStrip(state);
      const metaSemana = (state.perfil && Array.isArray(state.perfil.diasSemana)) ? state.perfil.diasSemana.length : 0;
      const otrasRutinas = rutinasActivas.filter(r => !rutinaHoy || r.id !== rutinaHoy.id);

      return `
        <div class="onepage-view">
          <div class="hero-card">
            <div class="hero-top">
              <span class="eyebrow">${hoyInfo.esDiaDeGym ? 'Hoy toca' : 'Día libre'}</span>
              ${checkinHoy ? `<span class="chip chip-ok">${renderIcon('check')} Ingresaste ${h(checkinHoy.horaLlegada || '')}</span>` : ''}
            </div>
            <h2 class="hero-title">${rutinaHoy ? h(rutinaHoy.nombre) : (hoyInfo.esDiaDeGym ? 'Entrenamiento del día' : 'Entrenamiento libre')}</h2>
            <p class="hero-sub">
              ${rutinaHoy
                ? `${(rutinaHoy.ejercicios || []).length} ejercicios · ${h(rutinaHoy.horario || '19:00')} hs`
                : (ultimo ? `Último entreno ${h(ultimo.haceTexto)} · ${ultimo.series} series` : 'Armás la sesión paso a paso al llegar.')}
            </p>
            <button type="button" class="btn-primary btn-xl hero-cta" data-action="checkin-gym-hoy" ${rutinaHoy ? `data-rutina-id="${h(rutinaHoy.id)}"` : ''}>
              ${renderIcon('play')}
              <span>${checkinHoy ? 'Nueva sesión' : 'Llegué al gimnasio'}</span>
            </button>
          </div>

          <div class="card card-flat semana-card">
            <div class="row-between">
              <span class="section-title">Esta semana</span>
              <span class="section-meta">${semana.hechos}${metaSemana ? ` de ${metaSemana}` : ''} ${semana.hechos === 1 && !metaSemana ? 'día' : 'días'}</span>
            </div>
            ${semana.html}
          </div>

          ${!tieneFicha ? `
            <button type="button" class="list-row" data-action="switch-tab" data-tab="salud">
              <span class="list-row-icon">${renderIcon('activity')}</span>
              <span class="list-row-text"><strong>Completá tu ficha</strong><small>Días, horario y objetivo</small></span>
              ${renderIcon('arrowRight')}
            </button>
          ` : ''}

          ${observacionesRecientes.length > 0 ? `
            <button type="button" class="list-row" data-action="switch-tab" data-tab="salud">
              <span class="list-row-icon">${renderIcon('user')}</span>
              <span class="list-row-text"><strong>Nota del profe</strong><small>${h(observacionesRecientes[0].texto)}</small></span>
              ${renderIcon('arrowRight')}
            </button>
          ` : ''}

          <div class="card card-flat card-fill">
            <div class="row-between">
              <span class="section-title">Mis rutinas</span>
              <button type="button" class="btn-link" data-action="open-rutina-builder">${renderIcon('plus')} Nueva</button>
            </div>

            <div class="onepage-scroll-list">
              ${otrasRutinas.length > 0 ? otrasRutinas.map(r => `
                <div class="rutina-row">
                  <div class="rutina-row-text">
                    <strong>${h(r.nombre)}</strong>
                    <small>${(r.dias || []).map(d => h(d.slice(0, 3))).join(' · ')}${(r.dias || []).length ? ' · ' : ''}${(r.ejercicios || []).length} ejercicios</small>
                  </div>
                  <button type="button" class="btn-icon-action" data-action="edit-rutina" data-rutina-id="${h(r.id)}" title="Editar">${renderIcon('edit')}</button>
                  <button type="button" class="btn-secondary btn-sm" data-action="start-workout" data-rutina-id="${h(r.id)}">Iniciar</button>
                </div>
              `).join('') : `
                <p class="empty-hint">
                  ${rutinaHoy ? 'No tenés otras rutinas guardadas.' : 'Todavía no guardaste rutinas. Podés entrenar libre y guardarla al terminar.'}
                </p>
              `}
            </div>
          </div>
        </div>
      `;
    }

    // SESIÓN ACTIVA: PSICOFÍSICO (1 PANTALLA SIN SCROLL) -> RUTINA DE HOY (PREVIA / A / B / CIERRE)
    const rawCfg = entActivo.modulosConfig || {};
    let pasoActual = rawCfg.pasoActual || 'psicofisico';
    if (pasoActual === 'activacion' || pasoActual === 'movilidad') pasoActual = 'rutina';
    const pasosValidos = ['psicofisico', 'rutina', 'A', 'B', 'cierre'];
    if (!pasosValidos.includes(pasoActual)) pasoActual = 'psicofisico';

    const cfg = {
      pasoActual,
      activacionActiva: rawCfg.activacionActiva !== false,
      movilidadActiva: rawCfg.movilidadActiva !== false,
      A: {
        modalidad: (rawCfg.A && rawCfg.A.modalidad) || 'horizontal',
        nombre: (rawCfg.A && rawCfg.A.nombre) || 'Bloque A',
        rondasObjetivo: Number(rawCfg.A && rawCfg.A.rondasObjetivo) || 3
      },
      B: {
        modalidad: (rawCfg.B && rawCfg.B.modalidad) || 'horizontal',
        nombre: (rawCfg.B && rawCfg.B.nombre) || 'Bloque B',
        rondasObjetivo: Number(rawCfg.B && rawCfg.B.rondasObjetivo) || 3
      },
      cierreActivo: rawCfg.cierreActivo !== false
    };

    // PASO 1 DEDICADO: PSICOFÍSICO UNIFICADO CON SALUD (SCROLLEABLE EN PANTALLAS CORTAS)
    if (cfg.pasoActual === 'psicofisico') {
      syncSaludDraftsWithState(state, Store.user);
      return `
        <div class="salud-scroll-view">
          <div class="step-head">
            <div>
              <span class="eyebrow">Antes de empezar</span>
              <h2 class="step-title">¿Cómo llegás hoy?</h2>
            </div>
            <button type="button" class="btn-link" data-action="set-workout-step" data-step="rutina">Saltar</button>
          </div>

          ${renderSaludFormBody(state, {
            fecha: hoyISO,
            origin: 'checkin',
            showDatePicker: false,
            submitAction: 'submit-step-psicofisico',
            submitLabel: 'Continuar'
          })}
        </div>
      `;
    }

    const rutinaAsociada = entActivo.rutinaId
      ? (state.rutinas || []).find(r => r.id === entActivo.rutinaId)
      : null;
    const seriesEntreno = (state.series || []).filter(
      s => s.entrenamientoId === entActivo.id && !s.deleted
    );
    const excluidosSesionMap = (state.ejerciciosExcluidosHoy && state.ejerciciosExcluidosHoy[entActivo.id]) || {};

    // 1. Módulo Activación
    const tieneEntradaActEstandar = Boolean(state.entradaEstandar && Array.isArray(state.entradaEstandar.activacion));
    const activacionesHoy = Engine.activacionesDe(state, entActivo.fecha || hoyISO);
    const activacionesExcluidas = state.activacionesExcluidas || {};
    const baseActivacion = tieneEntradaActEstandar
      ? []
      : (Engine.EJERCICIOS_ACTIVACION_BASE || []).filter(a => !activacionesExcluidas[a.id]);
    const extraActSesion = (state.ejerciciosSesionHoy || [])
      .filter(item => !item.deleted && (!item.entrenamientoId || item.entrenamientoId === entActivo.id) && (item.bloque === 'activacion' || item.segmento === 'activacion') && !activacionesExcluidas[item.ejercicioId])
      .map(item => {
        const ejObj = (state.ejercicios || []).find(e => e.id === item.ejercicioId) || (Engine.CATALOGO_EJERCICIOS || []).find(e => e.id === item.ejercicioId);
        return {
          id: item.ejercicioId,
          nombre: (ejObj && ejObj.nombre) || item.nombre || 'Activación',
          series: item.seriesObjetivo || 2,
          reps: item.repsObjetivo || '12',
          notas: item.notas || '',
          prescripcion: String(item.repsObjetivo || '').includes('×') ? String(item.repsObjetivo) : `${item.seriesObjetivo || 2} series × ${item.repsObjetivo || '12'}`,
          foco: (ejObj && ejObj.grupoMuscular) || 'Activación',
          completado: Boolean(item.completado),
          sesionItemId: item.id,
          esPersonalizadoEnSesion: true
        };
      });
    const mapActivacion = new Map();
    baseActivacion.forEach(a => mapActivacion.set(a.id, { ...a, completado: Boolean(activacionesHoy[a.id]) }));
    extraActSesion.forEach(a => {
      const done = tieneEntradaActEstandar ? Boolean(a.completado) : Boolean(activacionesHoy[a.id] || a.completado);
      mapActivacion.set(a.id, { ...a, completado: done });
    });
    const listaActivacionHoy = Array.from(mapActivacion.values());
    const actDoneCount = listaActivacionHoy.filter(a => a.completado).length;

    // 2. Módulo Movilidad
    const movilidadHoy = Engine.movilidadDe(state, entActivo.fecha || hoyISO);
    const movIdsSeen = new Set(movilidadHoy.map(m => m.ejercicioId));
    const movExtraSesion = (state.ejerciciosSesionHoy || [])
      .filter(item => !item.deleted && (!item.entrenamientoId || item.entrenamientoId === entActivo.id) && (item.bloque === 'movilidad' || item.segmento === 'movilidad') && !excluidosSesionMap[item.ejercicioId] && !movIdsSeen.has(item.ejercicioId))
      .map(item => {
        const ejObj = (state.ejercicios || []).find(e => e.id === item.ejercicioId) || (Engine.CATALOGO_EJERCICIOS || []).find(e => e.id === item.ejercicioId);
        return {
          id: item.id,
          ejercicioId: item.ejercicioId,
          nombre: (ejObj && ejObj.nombre) || item.nombre || 'Movilidad',
          series: item.seriesObjetivo || 2,
          reps: item.repsObjetivo || '12',
          pesoKg: item.pesoObjetivo || 0,
          notas: item.notas || '',
          completado: Boolean(item.completado),
          esSesionItem: true
        };
      });
    const listaMovilidadHoy = [...movilidadHoy, ...movExtraSesion];
    const hayMovilidadPrevia = (state.movilidad || []).some(m => !m.deleted && m.fecha && m.fecha < (entActivo.fecha || hoyISO));
    const entradaStdHoy = Engine.getEntradaEstandar(state);

    // 3. Ejercicios principales (Bloque A, Bloque B, Cierre) + AMRAP
    const bloquesAmrapHoy = (state.bloquesAmrap || []).filter(b => !b.deleted);
    let ejerciciosList = [];
    if (rutinaAsociada && Array.isArray(rutinaAsociada.ejercicios)) {
      ejerciciosList = rutinaAsociada.ejercicios
        .filter(re => !excluidosSesionMap[re.ejercicioId])
        .map(re => {
          const ej = (state.ejercicios || []).find(e => e.id === re.ejercicioId)
            || Engine.CATALOGO_EJERCICIOS.find(e => e.id === re.ejercicioId);
          return {
            ejercicio: ej || { id: re.ejercicioId, nombre: re.nombre || 'Ejercicio', grupoMuscular: 'general', equipo: 'barra' },
            bloque: ['A', 'B', 'cierre'].includes(re.bloque) ? re.bloque : 'A',
            targetSets: re.seriesObjetivo || 3,
            targetReps: re.repsObjetivo || '8-10',
            pesoObjetivo: Number(re.pesoObjetivo) || 0,
            rpeObjetivo: re.rpeObjetivo != null ? Number(re.rpeObjetivo) : null,
            notaProfesor: re.notaProfesor || '',
            sesionItemId: ''
          };
        });
    }

    const idsEnLista = new Set(ejerciciosList.map(item => item.ejercicio.id));
    (state.ejerciciosSesionHoy || [])
      .filter(item => !item.deleted && (!item.entrenamientoId || item.entrenamientoId === entActivo.id) && item.segmento !== 'activacion' && item.segmento !== 'movilidad' && item.bloque !== 'activacion' && item.bloque !== 'movilidad' && !excluidosSesionMap[item.ejercicioId])
      .forEach(item => {
        const resolvedBloque = ['A', 'B', 'cierre'].includes(item.bloque) ? item.bloque : 'A';
        const existingIdx = ejerciciosList.findIndex(x => x.ejercicio.id === item.ejercicioId);
        const ej = (state.ejercicios || []).find(e => e.id === item.ejercicioId)
          || Engine.CATALOGO_EJERCICIOS.find(e => e.id === item.ejercicioId);
        if (existingIdx >= 0 && ej) {
          ejerciciosList[existingIdx] = {
            ejercicio: ej,
            bloque: resolvedBloque,
            targetSets: item.seriesObjetivo || ejerciciosList[existingIdx].targetSets || 3,
            targetReps: item.repsObjetivo || ejerciciosList[existingIdx].targetReps || '8-10',
            pesoObjetivo: Number(item.pesoObjetivo) || ejerciciosList[existingIdx].pesoObjetivo || 0,
            rpeObjetivo: item.rpeObjetivo != null ? Number(item.rpeObjetivo) : (ejerciciosList[existingIdx].rpeObjetivo || null),
            notaProfesor: item.notas || ejerciciosList[existingIdx].notaProfesor || '',
            sesionItemId: item.id
          };
        } else if (!idsEnLista.has(item.ejercicioId) && ej) {
          idsEnLista.add(ej.id);
          ejerciciosList.push({
            ejercicio: ej,
            bloque: resolvedBloque,
            targetSets: item.seriesObjetivo || ej.seriesSugeridas || 3,
            targetReps: item.repsObjetivo || ej.repsSugeridas || '8-10',
            pesoObjetivo: Number(item.pesoObjetivo) || 0,
            rpeObjetivo: item.rpeObjetivo != null ? Number(item.rpeObjetivo) : null,
            notaProfesor: item.notas || '',
            sesionItemId: item.id
          });
        }
      });

    seriesEntreno.forEach(s => {
      if (!idsEnLista.has(s.ejercicioId) && !excluidosSesionMap[s.ejercicioId]) {
        const ej = (state.ejercicios || []).find(e => e.id === s.ejercicioId)
          || Engine.CATALOGO_EJERCICIOS.find(e => e.id === s.ejercicioId);
        if (ej && ej.grupoMuscular !== 'movilidad' && ej.grupoMuscular !== 'activacion') {
          idsEnLista.add(ej.id);
          ejerciciosList.push({
            ejercicio: ej,
            bloque: 'A',
            targetSets: ej.seriesSugeridas || 3,
            targetReps: ej.repsSugeridas || '8-10',
            notaProfesor: '',
            sesionItemId: ''
          });
        }
      }
    });

    ejerciciosList = Engine.aplicarOrdenSesion(state, entActivo.id, ejerciciosList);
    const ejerciciosBloqueA = ejerciciosList.filter(x => x.bloque === 'A');
    const ejerciciosBloqueB = ejerciciosList.filter(x => x.bloque === 'B');
    const ejerciciosCierre = ejerciciosList.filter(x => x.bloque === 'cierre');
    const estadoLabel = (readinessHoy && readinessHoy.estadoGeneral) || draftReadiness.estadoGeneral || 'Registrar';

    // Contenido de Rutina / Bloque A / Bloque B / Cierre
    let stepBodyHtml = '';
    if (cfg.pasoActual === 'rutina') {
      stepBodyHtml = `
        <div class="onepage-scroll-list">
          <div class="salud-hoy-strip">
            <span>${readinessHoy
              ? `Salud hoy: <strong>${h(readinessHoy.estadoGeneral || 'Bien')}</strong> · Energía ${readinessHoy.energia || 4}/5`
              : 'Salud hoy: sin registrar'}</span>
            <div style="display: flex; align-items: center; gap: 10px;">
              <label class="btn-link" style="display: inline-flex; align-items: center; gap: 4px; cursor: pointer;" title="Foto privada local con fecha (no se envía a ningún lado)">
                ${renderIcon('camera')} Foto
                <input type="file" accept="image/*" hidden data-action="upload-local-checkin-photo" data-origin="checkin" data-fecha="${hoyISO}">
              </label>
              <button type="button" class="btn-link" data-action="set-workout-step" data-step="psicofisico">${readinessHoy ? 'Editar' : 'Cargar'}</button>
            </div>
          </div>
          <div class="card modulo-card ${cfg.activacionActiva ? '' : 'off'}">
            <div class="row-between">
              <button type="button" class="modulo-switch" data-action="set-module-active" data-module="activacion" data-active="${cfg.activacionActiva ? '0' : '1'}" role="switch" aria-checked="${cfg.activacionActiva}" title="${cfg.activacionActiva ? 'Hoy no hago activación' : 'Sumar activación'}">
                <span class="switch ${cfg.activacionActiva ? 'on' : ''}"><i></i></span>
                <span class="section-title">Activación ${cfg.activacionActiva ? `<em>${actDoneCount}/${listaActivacionHoy.length}</em>` : '<em>hoy no</em>'}</span>
              </button>
              ${cfg.activacionActiva ? `
                <div class="row-gap">
                  <button type="button" class="btn-secondary btn-sm" data-action="open-catalog-picker" data-mode="workout" data-bloque="activacion" data-filter-group="activacion">
                    ${renderIcon('plus')} Agregar
                  </button>
                  <button type="button" class="btn-link" data-action="open-create-custom-ejercicio" data-bloque="activacion" data-grupo="activacion">Crear</button>
                </div>
              ` : ''}
            </div>
            ${!cfg.activacionActiva ? '' : `<div class="modulo-body">
              ${listaActivacionHoy.length === 0 ? `
                <p class="empty-hint">Sin ejercicios de activación.</p>
              ` : listaActivacionHoy.map(act => {
                const ejRef = (state.ejercicios || []).find(e => e.id === act.id) || (Engine.CATALOGO_EJERCICIOS || []).find(e => e.id === act.id);
                const media = ejRef ? Engine.resolveEjercicioMedia(ejRef) : {};
                const actSeries = act.series || 2;
                const actReps = act.reps || act.prescripcion || '12';
                return `
                  <div class="check-row ${act.completado ? 'done' : ''}">
                    <div class="check-row-inner">
                      <button type="button" class="check-box" data-action="toggle-act-mov-done" data-ejercicio-id="${h(act.id)}" data-entrenamiento-id="${h(entActivo.id)}" aria-label="Marcar ${h(act.nombre)} como hecho" aria-pressed="${act.completado}">
                        ${act.completado ? renderIcon('check') : ''}
                      </button>
                      ${media.illustrationUrl ? `<img class="check-row-img" src="${h(media.illustrationUrl)}" alt="" loading="lazy">` : ''}
                      <div class="check-row-text">
                        <strong>${h(act.nombre)}</strong>
                        <small>${h(act.prescripcion || `${actSeries} series × ${actReps}`)}</small>
                      </div>
                      <button type="button" class="btn-eye-icon" data-action="view-ejercicio" data-ejercicio-id="${h(act.id)}" title="Ver técnica">${renderIcon('eye')}</button>
                      <button type="button" class="btn-icon-action btn-move-actmov" data-action="move-act-mov" data-hacia="movilidad" data-ejercicio-id="${h(act.id)}" data-entrenamiento-id="${h(entActivo.id)}" data-series="${h(String(actSeries))}" data-reps="${h(String(actReps))}" data-notas="${h(act.notas || '')}" data-completado="${act.completado ? '1' : '0'}" title="Pasar a Movilidad">M</button>
                      <button type="button" class="btn-icon-action" data-action="open-edit-act-mov" data-tipo="activacion" data-es-sesion="${act.esPersonalizadoEnSesion ? '1' : '0'}" data-ejercicio-id="${h(act.id)}" data-entrenamiento-id="${h(entActivo.id)}" data-nombre="${h(act.nombre)}" data-series="${h(String(actSeries))}" data-reps="${h(String(actReps))}" data-notas="${h(act.notas || '')}" title="Editar series y repes">${renderIcon('edit')}</button>
                      <button type="button" class="btn-icon-action danger" data-action="${act.esPersonalizadoEnSesion ? 'delete-sesion-ej' : 'delete-activacion'}" data-act-id="${h(act.id)}" data-ejercicio-id="${h(act.id)}" data-entrenamiento-id="${h(entActivo.id)}" title="Quitar">${renderIcon('x')}</button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>`}
          </div>

          <div class="card modulo-card ${cfg.movilidadActiva ? '' : 'off'}">
            <div class="row-between">
              <button type="button" class="modulo-switch" data-action="set-module-active" data-module="movilidad" data-active="${cfg.movilidadActiva ? '0' : '1'}" role="switch" aria-checked="${cfg.movilidadActiva}" title="${cfg.movilidadActiva ? 'Hoy no hago movilidad' : 'Sumar movilidad'}">
                <span class="switch ${cfg.movilidadActiva ? 'on' : ''}"><i></i></span>
                <span class="section-title">Movilidad ${cfg.movilidadActiva ? `<em>${listaMovilidadHoy.filter(m => m.completado).length}/${listaMovilidadHoy.length}</em>` : '<em>hoy no</em>'}</span>
              </button>
              ${cfg.movilidadActiva ? `
                <div class="row-gap">
                  <button type="button" class="btn-secondary btn-sm" data-action="open-catalog-picker" data-mode="workout" data-bloque="movilidad" data-filter-group="movilidad">
                    ${renderIcon('plus')} Agregar
                  </button>
                  <button type="button" class="btn-link" data-action="open-create-custom-ejercicio" data-bloque="movilidad" data-grupo="movilidad">Crear</button>
                </div>
              ` : ''}
            </div>
            ${!cfg.movilidadActiva ? '' : `<div class="modulo-body">
              ${hayMovilidadPrevia && listaMovilidadHoy.length === 0 ? `
                <button type="button" class="btn-secondary btn-sm" data-action="repeat-last-movilidad" style="width: 100% !important; min-height: 30px; font-size: 11.5px !important;">
                  ${renderIcon('refresh')} Repetir movilidad de la última sesión
                </button>
              ` : ''}
              ${listaMovilidadHoy.length === 0 ? `
                <p class="empty-hint">Sin ejercicios de movilidad.</p>
              ` : `<div class="drag-list" data-drag-list="movilidad">${listaMovilidadHoy.map(m => {
                const ejRef = (state.ejercicios || []).find(e => e.id === m.ejercicioId) || (Engine.CATALOGO_EJERCICIOS || []).find(e => e.id === m.ejercicioId);
                const media = ejRef ? Engine.resolveEjercicioMedia(ejRef) : {};
                return `
                  <div class="check-row ${m.completado ? 'done' : ''}" data-drag-id="${m.esSesionItem ? 'ses' : 'mov'}:${h(m.id)}">
                    <div class="check-row-inner">
                      <span class="drag-handle" data-drag-handle title="Mantené y arrastrá para ordenar" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span>
                      <button type="button" class="check-box" data-action="toggle-act-mov-done" data-mov-id="${h(m.esSesionItem ? '' : m.id)}" data-ejercicio-id="${h(m.ejercicioId)}" data-entrenamiento-id="${h(entActivo.id)}" aria-label="Marcar ${h(m.nombre)} como hecho" aria-pressed="${Boolean(m.completado)}">
                        ${m.completado ? renderIcon('check') : ''}
                      </button>
                      ${media.illustrationUrl ? `<img class="check-row-img" src="${h(media.illustrationUrl)}" alt="" loading="lazy">` : ''}
                      <div class="check-row-text">
                        <strong>${h(m.nombre)}</strong>
                        <small>${m.series || 2} series × ${h(m.reps || '12')} reps${Number(m.pesoKg) > 0 ? ` · ${m.pesoKg} kg` : ''}</small>
                      </div>
                      <button type="button" class="btn-eye-icon" data-action="view-ejercicio" data-ejercicio-id="${h(m.ejercicioId)}" title="Ver técnica">${renderIcon('eye')}</button>
                      <button type="button" class="btn-icon-action btn-move-actmov" data-action="move-act-mov" data-hacia="activacion" data-mov-id="${h(m.esSesionItem ? '' : m.id)}" data-ejercicio-id="${h(m.ejercicioId)}" data-entrenamiento-id="${h(entActivo.id)}" data-series="${h(String(m.series || 2))}" data-reps="${h(String(m.reps || '12'))}" data-peso="${h(String(m.pesoKg || 0))}" data-notas="${h(m.notas || '')}" data-completado="${m.completado ? '1' : '0'}" title="Pasar a Activación">A</button>
                      <button type="button" class="btn-icon-action" data-action="open-edit-act-mov" data-tipo="movilidad" data-es-sesion="${m.esSesionItem ? '1' : '0'}" data-mov-id="${h(m.esSesionItem ? '' : m.id)}" data-ejercicio-id="${h(m.ejercicioId)}" data-entrenamiento-id="${h(entActivo.id)}" data-nombre="${h(m.nombre)}" data-series="${h(String(m.series || 2))}" data-reps="${h(String(m.reps || '12'))}" data-peso="${h(String(m.pesoKg || 0))}" data-notas="${h(m.notas || '')}" title="Editar series y repes">${renderIcon('edit')}</button>
                      <button type="button" class="btn-icon-action danger" data-action="${m.esSesionItem ? 'delete-sesion-ej' : 'delete-movilidad'}" data-mov-id="${h(m.id)}" data-ejercicio-id="${h(m.ejercicioId)}" data-entrenamiento-id="${h(entActivo.id)}" title="Quitar">${renderIcon('x')}</button>
                    </div>
                  </div>
                `;
              }).join('')}</div>`}
            </div>`}
          </div>

          <div class="estandar-session-bar">
            <div class="estandar-session-info">
              <strong>${entradaStdHoy.configurada ? 'Entrada estándar guardada' : 'Entrada estándar'}</strong>
              <small>${entradaStdHoy.configurada
                ? `${entradaStdHoy.activacion.length} act · ${entradaStdHoy.movilidad.length} mov (precarga automática)`
                : 'Guardá esta activación y movilidad para no cargarla cada día'}</small>
            </div>
            <div class="estandar-session-actions">
              <button type="button" class="btn-secondary btn-sm" data-action="save-entrada-estandar">${entradaStdHoy.configurada ? 'Actualizar' : 'Dejar estándar'}</button>
              <button type="button" class="btn-link" data-action="open-entrada-estandar-modal">Editar</button>
            </div>
          </div>

          ${bloquesAmrapHoy.map(b => `
            <div class="amrap-card" style="padding: 10px 12px;">
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px;">
                <div>
                  <span class="badge badge-neon" style="font-size: 10px;">AMRAP</span>
                  <strong style="font-size: 13px; margin-left: 6px;">${h(b.nombre)} (${b.rondasCompletadas || 0}/${b.rondasObjetivo || 4})</strong>
                </div>
                <button type="button" class="btn-serie-completa btn-sm" data-action="complete-amrap-round" data-amrap-id="${h(b.id)}" style="min-height: 28px; padding: 3px 9px; font-size: 11px !important;">
                  +1 Ronda
                </button>
              </div>
            </div>
          `).join('')}
        </div>

        <div style="display: flex; gap: 8px; flex-shrink: 0;">
          <button type="button" class="btn-secondary" data-action="set-workout-step" data-step="psicofisico" style="flex: 1;">
            ${renderIcon('arrowLeft')} Estado
          </button>
          <button type="button" class="btn-primary" data-action="set-workout-step" data-step="A" style="flex: 1.6;">
            Fuerza A ${renderIcon('arrowRight')}
          </button>
        </div>
      `;
    } else if (cfg.pasoActual === 'A') {
      stepBodyHtml = renderBloqueEntrenamientoStep(state, entActivo, cfg, 'A', ejerciciosBloqueA, seriesEntreno);
    } else if (cfg.pasoActual === 'B') {
      stepBodyHtml = renderBloqueEntrenamientoStep(state, entActivo, cfg, 'B', ejerciciosBloqueB, seriesEntreno);
    } else if (cfg.pasoActual === 'cierre') {
      stepBodyHtml = renderBloqueEntrenamientoStep(state, entActivo, cfg, 'cierre', ejerciciosCierre, seriesEntreno);
    }

    return `
      <div class="onepage-view">
        <div class="session-head">
          <div class="session-head-top">
            <h2 class="session-title">${h(rutinaAsociada ? rutinaAsociada.nombre : 'Sesión de hoy')}</h2>
            <button type="button" class="chip ${readinessHoy ? 'chip-ok' : ''}" data-action="set-workout-step" data-step="psicofisico" title="Cambiar mi estado de hoy">
              ${h(estadoLabel)}
            </button>
            <button type="button" class="btn-secondary btn-sm" data-action="finish-workout" data-entrenamiento-id="${h(entActivo.id)}">Terminar</button>
          </div>
          ${state.lastCoachPatchAt && state.lastCoachFecha === Engine.todayISO() ? `
            <div class="docente-plan-banner">
              ${renderIcon('user')} <span>Plan de hoy actualizado por <strong>${h(state.lastCoachName || 'tu profe')}</strong></span>
            </div>
          ` : ''}

          <div class="workout-stepper" role="tablist">
            ${[
              { step: 'rutina', label: 'Entrada', sub: `${listaActivacionHoy.length + listaMovilidadHoy.length} ej.`, done: actDoneCount > 0 },
              { step: 'A', label: 'Fuerza A', sub: `${ejerciciosBloqueA.length} ej.`, done: ejerciciosBloqueA.some(item => seriesEntreno.some(sr => sr.ejercicioId === item.ejercicio.id)) },
              { step: 'B', label: 'Fuerza B', sub: `${ejerciciosBloqueB.length} ej.`, done: ejerciciosBloqueB.some(item => seriesEntreno.some(sr => sr.ejercicioId === item.ejercicio.id)) },
              { step: 'cierre', label: 'Cierre', sub: `${ejerciciosCierre.length} ej.`, done: ejerciciosCierre.some(item => seriesEntreno.some(sr => sr.ejercicioId === item.ejercicio.id)) }
            ].map(st => `
              <button type="button" class="step-pill ${cfg.pasoActual === st.step ? 'active' : ''} ${st.done ? 'done' : ''}" data-action="set-workout-step" data-step="${st.step}" role="tab" aria-selected="${cfg.pasoActual === st.step}">
                <span class="step-pill-label">${st.label}</span>
                <span class="step-pill-sub">${st.sub}</span>
              </button>
            `).join('')}
          </div>
        </div>

        ${stepBodyHtml}
      </div>
    `;
  }

  // 6.2 Pestaña MIS RUTINAS & CATÁLOGO ESTANDARIZADO COMPLETO (One-Page con pestañas internas)
  function renderAlumnoRutinasSection(state) {
    const rutinas = (state.rutinas || []).filter(r => !r.deleted);
    const catalogo = Engine.getCatalogoVisible(state.ejercicios || []);
    const catalogoFiltrado = catalogo.filter(e => catalogoFiltroGrupo === 'todos' || e.grupoMuscular === catalogoFiltroGrupo);
    const nombreGrupo = g => (g === 'todos' ? 'Todos' : g === 'activacion' ? 'Activación' : g === 'amrap' ? 'AMRAP' : g.charAt(0).toUpperCase() + g.slice(1));
    const plantillas = Engine.PLANTILLAS_INICIO || [];
    const entradaStd = Engine.getEntradaEstandar(state);

    return `
      <div class="onepage-view">
        <div class="seg">
          <button type="button" class="seg-btn ${rutinasSubTab === 'rutinas' ? 'active' : ''}" data-action="set-rutinas-subtab" data-subtab="rutinas">Mis rutinas</button>
          <button type="button" class="seg-btn ${rutinasSubTab === 'catalogo' ? 'active' : ''}" data-action="set-rutinas-subtab" data-subtab="catalogo">Ejercicios</button>
        </div>

        ${rutinasSubTab === 'rutinas' ? `
          <div class="row-between" style="flex-shrink: 0; padding: 0 2px;">
            <span class="section-meta">${rutinas.length} ${rutinas.length === 1 ? 'rutina' : 'rutinas'}</span>
            <div class="row-gap">
              <button type="button" class="btn-link" data-action="open-amrap-builder">AMRAP</button>
              <button type="button" class="btn-primary btn-sm" data-action="open-rutina-builder">${renderIcon('plus')} Nueva</button>
            </div>
          </div>

          <div class="onepage-scroll-list">
            <div class="card entrada-estandar-card">
              <div class="entrada-estandar-header">
                <div class="entrada-estandar-title">
                  <strong>Activación y Movilidad estándar</strong>
                  <small>${entradaStd.configurada
                    ? `${entradaStd.activacion.length} activación · ${entradaStd.movilidad.length} movilidad · precarga automática`
                    : `Base (${entradaStd.activacion.length} act${entradaStd.movilidad.length ? ` · ${entradaStd.movilidad.length} mov` : ''}) · tocá Configurar`}</small>
                </div>
                <button type="button" class="btn-secondary btn-sm" data-action="open-entrada-estandar-modal">${entradaStd.configurada ? 'Editar' : 'Configurar'}</button>
              </div>
            </div>

            ${rutinas.length === 0 ? `
              <div class="empty-state">
                <span class="empty-state-icon">${renderIcon('clipboard')}</span>
                <strong>Todavía no tenés rutinas</strong>
                <p>Empezá en 1 toque con una plantilla base o armá la tuya desde cero.</p>
                <div class="starter-tpl-grid">
                  ${plantillas.map(tpl => `
                    <button type="button" class="starter-tpl-btn" data-action="apply-starter-template" data-template-id="${h(tpl.id)}">
                      <strong>${h(tpl.nombre)}</strong>
                      <small>${h(tpl.subtitulo)}</small>
                    </button>
                  `).join('')}
                </div>
                <button type="button" class="btn-secondary" data-action="open-rutina-builder" style="width: auto; margin-top: 4px;">Crear rutina personalizada</button>
              </div>
            ` : `
              ${rutinas.map(r => `
                <div class="card rutina-card">
                  <div class="row-between">
                    <div class="rutina-row-text">
                      <strong>${h(r.nombre)}</strong>
                      <small>${(r.dias || []).map(d => h(d.slice(0, 3))).join(' · ')}${(r.dias || []).length ? ' · ' : ''}${h(r.horario || '19:00')} hs</small>
                    </div>
                    <div class="row-gap">
                      <button type="button" class="btn-icon-action" data-action="edit-rutina" data-rutina-id="${h(r.id)}" title="Editar rutina">${renderIcon('edit')}</button>
                      <button type="button" class="btn-icon-action danger" data-action="delete-rutina" data-rutina-id="${h(r.id)}" title="Borrar rutina">${renderIcon('trash')}</button>
                    </div>
                  </div>

                  ${(r.ejercicios || []).length === 0 ? '' : `
                    <div class="rutina-ej-list">
                      ${r.ejercicios.map((re, idx) => {
                        const ej = (state.ejercicios || []).find(e => e.id === re.ejercicioId)
                          || Engine.CATALOGO_EJERCICIOS.find(e => e.id === re.ejercicioId)
                          || { nombre: re.nombre || re.ejercicioId, grupoMuscular: '', equipo: '' };
                        return `
                          <div class="rutina-ej">
                            <button type="button" class="rutina-ej-name" data-action="view-ejercicio" data-ejercicio-id="${h(re.ejercicioId)}" title="Ver técnica">${h(ej ? ej.nombre : re.ejercicioId)}</button>
                            <span class="rutina-ej-meta">${re.seriesObjetivo}×${h(re.repsObjetivo)}</span>
                            <button type="button" class="rutina-ej-x" data-action="remove-ej-from-rutina" data-rutina-id="${h(r.id)}" data-index="${idx}" title="Quitar" aria-label="Quitar ${h(ej ? ej.nombre : '')}">${renderIcon('x')}</button>
                          </div>
                        `;
                      }).join('')}
                    </div>
                  `}

                  <div class="row-between">
                    <button type="button" class="btn-link" data-action="open-catalog-picker" data-mode="append-to-rutina" data-rutina-id="${h(r.id)}" style="padding-left: 0;">${renderIcon('plus')} Agregar ejercicio</button>
                    <button type="button" class="btn-secondary btn-sm" data-action="start-workout" data-rutina-id="${h(r.id)}">Iniciar</button>
                  </div>
                </div>
              `).join('')}
            `}
          </div>
        ` : `
          <div class="chip-scroller">
            ${GRUPOS_CATALOGO.map(g => `
              <button type="button" class="chip chip-filter ${catalogoFiltroGrupo === g ? 'active' : ''}" data-action="filter-catalog-group" data-group="${g}">${nombreGrupo(g)}</button>
            `).join('')}
          </div>

          <div class="card card-fill" style="padding: 6px 6px 6px 14px !important;">
            <div class="onepage-scroll-list" style="gap: 0;">
              <button type="button" class="catalog-row catalog-row-create" data-action="open-create-custom-ejercicio">
                <span class="list-row-icon">${renderIcon('plus')}</span>
                <span class="check-row-text"><strong>Crear ejercicio</strong><small>Si el tuyo no figura en la lista</small></span>
              </button>
              ${catalogoFiltrado.map(e => {
                const media = Engine.resolveEjercicioMedia(e);
                return `
                  <div class="catalog-row">
                    <div class="ej-thumb" data-action="view-ejercicio" data-ejercicio-id="${h(e.id)}" style="width: 42px; height: 42px;">
                      ${media.illustrationUrl ? `<img class="ej-thumb-img" src="${h(media.illustrationUrl)}" alt="" loading="lazy">` : `<div class="ej-thumb-fallback">${h((e.nombre || 'EJ').slice(0, 2).toUpperCase())}</div>`}
                    </div>
                    <button type="button" class="check-row-text" data-action="view-ejercicio" data-ejercicio-id="${h(e.id)}" style="text-align: left;">
                      <strong>${h(e.nombre)}</strong>
                      <small style="text-transform: capitalize;">${h(e.grupoMuscular)} · ${h(e.equipo)}</small>
                    </button>
                    <button type="button" class="btn-icon-action" data-action="add-catalog-to-today" data-ejercicio-id="${h(e.id)}" title="Sumar a la sesión de hoy" aria-label="Sumar ${h(e.nombre)} a hoy">${renderIcon('plus')}</button>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `}
      </div>
    `;
  }

  // 6.2b Pestaña HISTÓRICO: ORGANIZADO POR CLASE Y POR EJERCICIO (SOLO EJERCICIOS REALIZADOS)
  function renderAlumnoHistoricoSection(state, user) {
    const todosEjerciciosMap = new Map();
    [...(state.ejercicios || []), ...Engine.CATALOGO_EJERCICIOS].forEach(e => {
      if (e && e.id && !e.deleted && !todosEjerciciosMap.has(e.id)) {
        todosEjerciciosMap.set(e.id, e);
      }
    });

    const seriesActivas = (state.series || []).filter(s => !s.deleted && s.completada);
    const volumenTotal = seriesActivas.reduce((acc, s) => acc + Engine.computeVolumenSerie(s, todosEjerciciosMap), 0);

    // 1. Construir lista de EJERCICIOS REALIZADOS con resumen histórico completo desde Engine
    const ejerciciosRealizados = [];
    todosEjerciciosMap.forEach(ej => {
      const resumen = Engine.computeResumenEjercicioHistorico(state, ej.id);
      if (resumen && resumen.totalClases > 0) {
        ejerciciosRealizados.push(resumen);
      }
    });

    // Ordenar ejercicios realizados: primero los más recientes y con más clases
    ejerciciosRealizados.sort((a, b) => {
      const cmp = (b.ultimaFecha || '').localeCompare(a.ultimaFecha || '');
      if (cmp !== 0) return cmp;
      return b.totalClases - a.totalClases;
    });

    // 2. Construir lista de CLASES REALIZADAS (con los ejercicios hechos en cada clase)
    const entrenamientosMap = new Map();
    (state.entrenamientos || []).filter(t => !t.deleted).forEach(t => entrenamientosMap.set(t.id, t));

    const seriesPorEntreno = new Map();
    seriesActivas.forEach(s => {
      if (!seriesPorEntreno.has(s.entrenamientoId)) {
        seriesPorEntreno.set(s.entrenamientoId, []);
      }
      seriesPorEntreno.get(s.entrenamientoId).push(s);
    });

    const clasesRealizadas = [];
    seriesPorEntreno.forEach((sList, entId) => {
      const ent = entrenamientosMap.get(entId);
      const fecha = (ent && ent.fecha) || (sList[0] && sList[0].fecha) || Engine.todayISO();
      const rutina = ent && ent.rutinaId ? (state.rutinas || []).find(r => r.id === ent.rutinaId) : null;
      const nombreClase = (ent && ent.nombre) || (rutina && rutina.nombre) || 'Sesión de entrenamiento';

      // Agrupar por ejercicio dentro de esta clase
      const porEjMap = new Map();
      sList.forEach(s => {
        if (!porEjMap.has(s.ejercicioId)) porEjMap.set(s.ejercicioId, []);
        porEjMap.get(s.ejercicioId).push(s);
      });

      const detalleEjercicios = [];
      porEjMap.forEach((ejSeries, ejId) => {
        const ejObj = todosEjerciciosMap.get(ejId) || { id: ejId, nombre: 'Ejercicio', grupoMuscular: 'fuerza', equipo: 'peso' };
        const mejor = ejSeries.reduce((best, cur) => {
          if (!best) return cur;
          return Engine.compute1RM(cur.pesoKg, cur.reps) >= Engine.compute1RM(best.pesoKg, best.reps) ? cur : best;
        }, ejSeries[0]);
        detalleEjercicios.push({
          ej: ejObj,
          cantidadSeries: ejSeries.length,
          pesoKg: mejor ? mejor.pesoKg : 0,
          reps: mejor ? mejor.reps : 0
        });
      });

      const volClase = sList.reduce((acc, s) => acc + Engine.computeVolumenSerie(s, todosEjerciciosMap), 0);
      clasesRealizadas.push({
        id: entId,
        fecha,
        hora: (ent && ent.inicio) || '',
        nombre: nombreClase,
        totalSeries: sList.length,
        volumen: volClase,
        ejercicios: detalleEjercicios
      });
    });

    clasesRealizadas.sort((a, b) => (b.fecha || '').localeCompare(a.fecha || ''));

    const q = (historialBusqueda || '').toLowerCase().trim();
    const ejerciciosFiltrados = ejerciciosRealizados.filter(item => {
      if (!q) return true;
      return (item.ej.nombre || '').toLowerCase().includes(q) || (item.ej.grupoMuscular || '').toLowerCase().includes(q);
    });

    const clasesFiltradas = clasesRealizadas.filter(cl => {
      if (!q) return true;
      if ((cl.nombre || '').toLowerCase().includes(q) || (cl.fecha || '').includes(q)) return true;
      return cl.ejercicios.some(d => (d.ej.nombre || '').toLowerCase().includes(q) || (d.ej.grupoMuscular || '').toLowerCase().includes(q));
    });

    const fechaCorta = iso => {
      if (!iso) return '';
      try {
        const t = new Date(iso + 'T12:00:00').toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'short' }).replace(/\./g, '');
        return t.charAt(0).toUpperCase() + t.slice(1);
      } catch (_) {
        return iso.split('-').reverse().join('/');
      }
    };
    const kg = n => `${Math.round(n).toLocaleString('es-AR')} kg`;
    const kgCorto = n => {
      const v = Math.round(Number(n) || 0);
      return v >= 1000 ? `${(v / 1000).toFixed(1).replace(/\.0$/, '').replace('.', ',')}k` : `${v}`;
    };
    const renderClasesVolumenChart = (listaAsc, title = 'Total kg por clase') => {
      const slice = Array.isArray(listaAsc) ? listaAsc.slice(-10) : [];
      if (slice.length === 0) return '';
      const maxVol = Math.max(1, ...slice.map(c => Number(c.volumen) || 0));
      return `
        <div class="card card-flat chart-card">
          <div class="row-between">
            <span class="section-title">${h(title)}</span>
            <span class="section-meta">Tocá una barra para ver</span>
          </div>
          <div class="vol-bar-chart" role="list" aria-label="${h(title)}">
            ${slice.map(c => {
              const vol = Math.round(Number(c.volumen) || 0);
              const pct = Math.max(10, Math.round((vol / maxVol) * 100));
              const fParts = String(c.fecha || '').split('-');
              const ddmm = fParts.length === 3 ? `${fParts[2]}/${fParts[1]}` : (c.fecha || '');
              return `
                <button type="button" class="vol-bar-col" data-action="open-detalle-clase" data-entrenamiento-id="${h(c.id)}" title="${h(c.nombre)}: ${vol.toLocaleString('es-AR')} kg">
                  <span class="vol-bar-val">${h(kgCorto(vol))}</span>
                  <span class="vol-bar-track-v"><i class="vol-bar-fill-v" style="height: ${pct}%;"></i></span>
                  <span class="vol-bar-lbl">${h(ddmm)}</span>
                </button>
              `;
            }).join('')}
          </div>
        </div>
      `;
    };

    const clasesAsc = [...clasesFiltradas].sort((a, b) => (a.fecha || '').localeCompare(b.fecha || ''));

    return `
      <div class="onepage-view">
        <div class="kpi-row">
          <div class="kpi"><strong>${clasesRealizadas.length}</strong><span>${clasesRealizadas.length === 1 ? 'clase' : 'clases'}</span></div>
          <div class="kpi"><strong>${ejerciciosRealizados.length}</strong><span>ejercicios</span></div>
          <div class="kpi"><strong>${Math.round(volumenTotal).toLocaleString('es-AR')}</strong><span>kg movidos</span></div>
        </div>

        <div class="seg">
          <button type="button" class="seg-btn ${historicoModo === 'clases' ? 'active' : ''}" data-action="set-historico-modo" data-modo="clases">Por clase</button>
          <button type="button" class="seg-btn ${historicoModo === 'ejercicios' ? 'active' : ''}" data-action="set-historico-modo" data-modo="ejercicios">Por ejercicio</button>
          <button type="button" class="seg-btn ${historicoModo === 'evolucion' ? 'active' : ''}" data-action="set-historico-modo" data-modo="evolucion">Evolución</button>
        </div>

        ${historicoModo !== 'evolucion' && ((historicoModo === 'ejercicios' && ejerciciosRealizados.length > 0) || clasesRealizadas.length > 1 || historialBusqueda) ? `
          <div class="search-box">
            ${renderIcon('search')}
            <input type="text" id="historial-search-input" class="form-input" placeholder="${historicoModo === 'clases' ? 'Buscar clase o ejercicio' : 'Buscar ejercicio (ej. press banco)'}" value="${h(historialBusqueda)}" data-action="search-historial">
            ${historialBusqueda ? `<button type="button" class="search-clear" data-action="clear-historial-search" aria-label="Borrar búsqueda">${renderIcon('x')}</button>` : ''}
          </div>
        ` : ''}

        <div class="onepage-scroll-list">
          ${historicoModo === 'evolucion' ? renderPerformanceDashboard(state, renderClasesVolumenChart) : (historicoModo === 'clases' ? (
            clasesFiltradas.length === 0 ? (clasesRealizadas.length === 0 ? `
              <div class="empty-state">
                <span class="empty-state-icon">${renderIcon('chart')}</span>
                <strong>Tu historial empieza hoy</strong>
                <p>Cada sesión que guardes aparece acá con sus ejercicios, series y kilos.</p>
              </div>
            ` : `<p class="empty-hint">Nada coincide con "${h(historialBusqueda)}".</p>`) : `
              ${renderClasesVolumenChart(clasesAsc)}
              ${clasesFiltradas.map(cl => {
                const resumenEjs = cl.ejercicios.slice(0, 3).map(d => d.ej.nombre).join(' · ')
                  + (cl.ejercicios.length > 3 ? ` +${cl.ejercicios.length - 3}` : '');
                return `
                  <button type="button" class="card hist-card hist-clase-btn" data-action="open-detalle-clase" data-entrenamiento-id="${h(cl.id)}">
                    <div class="row-between" style="width: 100%;">
                      <div class="rutina-row-text" style="text-align: left;">
                        <strong>${h(cl.nombre)}</strong>
                        <small>${h(fechaCorta(cl.fecha))} · ${cl.totalSeries} series · ${cl.ejercicios.length} ej.</small>
                      </div>
                      <span class="hist-vol">${kg(cl.volumen)}</span>
                    </div>
                    ${resumenEjs ? `<div class="hist-clase-preview"><span>${h(resumenEjs)}</span><strong>Ver detalle →</strong></div>` : ''}
                  </button>
                `;
              }).join('')}
            `
          ) : (
            ejerciciosFiltrados.length === 0 ? (ejerciciosRealizados.length === 0 ? `
              <div class="empty-state">
                <span class="empty-state-icon">${renderIcon('dumbbell')}</span>
                <strong>Todavía no hiciste ejercicios</strong>
                <p>Acá vas a ver solo los ejercicios que realmente hiciste, con tu mejor marca.</p>
              </div>
            ` : `<p class="empty-hint">Nada coincide con "${h(historialBusqueda)}".</p>`) : ejerciciosFiltrados.map(item => {
              const { ej, totalClases, totalSeries, mejorPeso, mejorReps, mejor1RM, volumenAcumulado, ultimaFecha, deltaPesoKg } = item;
              const media = item.media || Engine.resolveEjercicioMedia(ej);
              const subMeta = [
                `${totalClases} ${totalClases === 1 ? 'clase' : 'clases'}`,
                `${totalSeries} ser.`,
                kg(volumenAcumulado),
                mejor1RM > 0 ? `1RM ${mejor1RM} kg` : ''
              ].filter(Boolean).join(' · ');
              const deltaTxt = totalClases >= 2 && deltaPesoKg !== 0
                ? `${deltaPesoKg > 0 ? '+' : ''}${deltaPesoKg} kg`
                : (ultimaFecha ? fechaCorta(ultimaFecha) : '');
              return `
                <button type="button" class="card hist-card hist-ej-btn" data-action="open-detalle-ej-historico" data-ejercicio-id="${h(ej.id)}">
                  <span class="ej-thumb" style="width: 44px; height: 44px;">
                    ${media.illustrationUrl ? `<img class="ej-thumb-img" src="${h(media.illustrationUrl)}" alt="" loading="lazy">` : `<span class="ej-thumb-fallback">${h((ej.nombre || 'EJ').slice(0, 2).toUpperCase())}</span>`}
                  </span>
                  <span class="rutina-row-text" style="text-align: left;">
                    <strong>${h(ej.nombre)}</strong>
                    <small>${h(subMeta)}</small>
                    <small class="hist-ej-foot">${h(ej.grupoMuscular || '')}${ej.equipo ? ` · ${h(ej.equipo)}` : ''}${deltaTxt ? ` · ${h(deltaTxt)}` : ''}</small>
                  </span>
                  <span class="hist-best">
                    <strong>${mejorPeso} kg</strong>
                    <small>× ${mejorReps} mejor</small>
                    <span class="hist-ej-link">Ver todo →</span>
                  </span>
                </button>
              `;
            }).join('')
          ))}
        </div>
      </div>
    `;
  }

  /**
   * Tablero Evolutivo de Performance del Alumno (usado en Histórico → Evolución y vista Profesor).
   */
  function renderPerformanceDashboard(state, renderClasesChartFn = null) {
    const perfBase = Engine.computePerformanceAlumno(state, {
      ejercicioId: evolucionEjercicioId,
      dias: evolucionPeriodoDias
    });
    const normTxt = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const filtroNorm = normTxt(evolucionEjFiltro).trim();
    const ejsFiltrados = filtroNorm
      ? perfBase.ejerciciosDisponibles.filter(e => normTxt(e.nombre).includes(filtroNorm))
      : perfBase.ejerciciosDisponibles;

    const targetEjId = ejsFiltrados.some(e => e.id === perfBase.ejercicioSeleccionadoId)
      ? perfBase.ejercicioSeleccionadoId
      : (ejsFiltrados[0] ? ejsFiltrados[0].id : perfBase.ejercicioSeleccionadoId);

    const perf = targetEjId && targetEjId !== perfBase.ejercicioSeleccionadoId
      ? Engine.computePerformanceAlumno(state, { ejercicioId: targetEjId, dias: evolucionPeriodoDias })
      : perfBase;

    const pts = perf.serieEjercicio || [];
    const ejSelected = perf.ejerciciosDisponibles.find(e => e.id === perf.ejercicioSeleccionadoId);
    const metricKey = ['1rm', 'peso', 'volumen'].includes(evolucionMetric) ? evolucionMetric : '1rm';
    const matizKey = evolucionMatiz === 'reps' ? 'reps' : 'rpe';
    const metricLabel = metricKey === 'peso' ? 'Peso máx. (kg)' : (metricKey === 'volumen' ? 'Volumen por sesión (kg)' : 'Curva de fuerza (1RM est.)');
    const getMetricVal = p => metricKey === 'peso' ? (Number(p.maxPeso) || 0) : (metricKey === 'volumen' ? (Number(p.volumen) || 0) : (Number(p.est1RM) || 0));

    const fmtCorto = n => {
      const v = Math.round((Number(n) || 0) * 10) / 10;
      if (Math.abs(v) >= 1000) {
        return `${(v / 1000).toFixed(1).replace(/\.0$/, '').replace('.', ',')}k`;
      }
      return String(v);
    };
    const fmtDateTick = iso => {
      const p = String(iso || '').split('-');
      return p.length === 3 ? `${p[2]}/${p[1]}` : String(iso || '').slice(5);
    };
    const renderTrendBadge = (deltaVal, deltaPct, suffix = 'kg') => {
      if (deltaVal == null) return '';
      const cls = deltaVal > 0 ? 'up' : (deltaVal < 0 ? 'down' : 'flat');
      const arrow = deltaVal > 0 ? '▲' : (deltaVal < 0 ? '▼' : '=');
      const valTxt = deltaVal === 0
        ? 'Estable'
        : `${deltaVal > 0 ? '+' : ''}${fmtCorto(deltaVal)} ${suffix}${deltaPct != null ? ` (${deltaPct > 0 ? '+' : ''}${deltaPct}%)` : ''}`;
      return `<span class="perf-trend-badge ${cls}">${arrow} ${h(valTxt)}</span>`;
    };

    const renderEvolucionDualChartSVG = ({ points, getKg, getMatizVal, getRpeNivel, matizMode, ariaLabel, tapAction, buildTapAttrs }) => {
      if (!points || points.length === 0) return '';
      const w = 320;
      const ht = 172;
      const pL = 32;
      const pR = 30;
      const pT = 22;
      const pB = 24;
      const pw = w - pL - pR;
      const ph = ht - pT - pB;

      const kgVals = points.map(p => Number(getKg(p)) || 0);
      const rawMinKg = Math.min(...kgVals);
      const rawMaxKg = Math.max(...kgVals);
      const padKg = Math.max(2, Math.round((rawMaxKg - rawMinKg) * 0.18) || (rawMaxKg >= 200 ? 30 : 4));
      const minKg = Math.max(0, rawMinKg - padKg);
      const maxKg = Math.max(minKg + 5, rawMaxKg + padKg);

      const gx = i => points.length === 1 ? pL + pw / 2 : pL + (i / (points.length - 1)) * pw;
      const gyKg = v => pT + ph - ((v - minKg) / Math.max(1, maxKg - minKg)) * ph;

      // Eje secundario (Matiz: RPE o Repeticiones)
      const secVals = points.map(getMatizVal);
      const validSec = secVals.filter(v => v != null && Number.isFinite(Number(v)) && Number(v) > 0).map(Number);
      let secMin = 0;
      let secMax = 10;
      if (matizMode === 'rpe') {
        secMin = validSec.length ? Math.max(1, Math.floor(Math.min(...validSec) - 1)) : 5;
        if (secMin > 7) secMin = 6;
        secMax = 10;
      } else {
        const mxR = validSec.length ? Math.max(...validSec) : 12;
        secMin = 0;
        secMax = Math.max(5, Math.ceil(mxR * 1.2));
      }
      const gySec = v => pT + ph - ((Number(v) - secMin) / Math.max(1, secMax - secMin)) * ph;

      // Segmentos de línea principal coloreados por crecimiento (verde) vs decrecimiento (rosa)
      const segsHtml = [];
      for (let i = 1; i < points.length; i++) {
        const vPrev = kgVals[i - 1];
        const vCur = kgVals[i];
        const strokeCol = vCur > vPrev
          ? 'var(--accent-emerald)'
          : (vCur < vPrev ? 'var(--accent-rose)' : 'var(--accent)');
        segsHtml.push(
          `<line class="perf-seg-line" data-trend="${vCur > vPrev ? 'up' : (vCur < vPrev ? 'down' : 'flat')}" x1="${gx(i - 1).toFixed(1)}" y1="${gyKg(vPrev).toFixed(1)}" x2="${gx(i).toFixed(1)}" y2="${gyKg(vCur).toFixed(1)}" stroke="${strokeCol}" stroke-width="2.6" stroke-linecap="round" pointer-events="none" />`
        );
      }

      // Área sutil bajo la curva de kg
      const areaPts = points.length >= 2
        ? `${gx(0).toFixed(1)},${(ht - pB).toFixed(1)} ` +
          points.map((p, i) => `${gx(i).toFixed(1)},${gyKg(kgVals[i]).toFixed(1)}`).join(' ') +
          ` ${gx(points.length - 1).toFixed(1)},${(ht - pB).toFixed(1)}`
        : '';

      // Capa secundaria matiz
      let secOverlayHtml = '';
      if (matizMode === 'reps' && validSec.length > 0) {
        const barW = Math.max(6, Math.min(16, Math.round(pw / Math.max(points.length * 1.9, 6))));
        const secBarBaseY = ht - pB;
        const bars = points.map((p, i) => {
          const sv = secVals[i];
          if (sv == null || sv <= 0) return '';
          const yTop = gySec(sv);
          const barH = Math.max(3, secBarBaseY - yTop);
          return `<rect x="${(gx(i) - barW / 2).toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW}" height="${barH.toFixed(1)}" rx="2.5" fill="#38BDF8" fill-opacity="0.18" pointer-events="none" />`;
        }).join('');
        const secPts = points.map((p, i) => secVals[i] > 0 ? `${gx(i).toFixed(1)},${gySec(secVals[i]).toFixed(1)}` : null).filter(Boolean).join(' ');
        secOverlayHtml = `
          ${bars}
          ${points.filter((_, i) => secVals[i] > 0).length >= 2 ? `<polyline fill="none" stroke="#38BDF8" stroke-width="1.5" stroke-dasharray="3 2.5" stroke-linecap="round" points="${secPts}" pointer-events="none" />` : ''}
        `;
      } else if (matizMode === 'rpe' && validSec.length >= 2) {
        const secPts = points.map((p, i) => secVals[i] != null && secVals[i] > 0 ? `${gx(i).toFixed(1)},${gySec(secVals[i]).toFixed(1)}` : null).filter(Boolean).join(' ');
        secOverlayHtml = `
          <polyline fill="none" stroke="#F59E0B" stroke-width="1.6" stroke-dasharray="3 2.5" stroke-linecap="round" points="${secPts}" pointer-events="none" />
        `;
      }

      const rpeColorMap = {
        suave: 'var(--accent-emerald)',
        optimo: '#F59E0B',
        limite: 'var(--accent-rose)',
        sin_rpe: 'var(--accent)'
      };

      const n = points.length;
      const showKgLabel = i => n <= 6 || i === 0 || i === n - 1 || i % 2 === 0 || points[i].isPR;
      const showTick = i => n <= 5 || i === 0 || i === n - 1 || i === Math.floor((n - 1) / 2);

      return `
        <svg viewBox="0 0 ${w} ${ht}" class="perf-svg perf-svg-dual" role="img" aria-label="${h(ariaLabel)}">
          <line x1="${pL}" y1="${pT}" x2="${w - pR}" y2="${pT}" stroke="var(--border-subtle)" stroke-opacity="0.45" stroke-dasharray="2 3" pointer-events="none" />
          <line x1="${pL}" y1="${(pT + ph / 2).toFixed(1)}" x2="${w - pR}" y2="${(pT + ph / 2).toFixed(1)}" stroke="var(--border-subtle)" stroke-opacity="0.35" stroke-dasharray="2 3" pointer-events="none" />
          <line x1="${pL}" y1="${pT}" x2="${pL}" y2="${ht - pB}" stroke="var(--border-subtle)" stroke-width="1" pointer-events="none" />
          <line x1="${pL}" y1="${ht - pB}" x2="${w - pR}" y2="${ht - pB}" stroke="var(--border-subtle)" stroke-width="1" pointer-events="none" />

          <text x="${pL - 4}" y="${pT + 4}" font-size="8.5" text-anchor="end" fill="var(--text-dim)" pointer-events="none">${h(fmtCorto(maxKg))}</text>
          <text x="${pL - 4}" y="${ht - pB}" font-size="8.5" text-anchor="end" fill="var(--text-dim)" pointer-events="none">${h(fmtCorto(minKg))}</text>

          ${validSec.length > 0 ? `
            <text x="${w - pR + 4}" y="${pT + 4}" font-size="8" fill="${matizMode === 'rpe' ? '#F59E0B' : '#38BDF8'}" pointer-events="none">${matizMode === 'rpe' ? `RPE ${secMax}` : `${secMax}r`}</text>
            <text x="${w - pR + 4}" y="${ht - pB}" font-size="8" fill="${matizMode === 'rpe' ? '#F59E0B' : '#38BDF8'}" pointer-events="none">${matizMode === 'rpe' ? secMin : '0'}</text>
          ` : ''}

          ${areaPts ? `<polygon points="${areaPts}" fill="var(--accent)" fill-opacity="0.06" pointer-events="none" />` : ''}
          ${secOverlayHtml}
          ${segsHtml.join('')}

          ${points.map((p, i) => showTick(i) ? `<text x="${gx(i).toFixed(1)}" y="${ht - 5}" font-size="8" text-anchor="middle" fill="var(--text-dim)" pointer-events="none">${h(fmtDateTick(p.fecha))}</text>` : '').join('')}

          ${points.map((p, i) => {
            const vKg = kgVals[i];
            const cx = gx(i).toFixed(1);
            const cy = gyKg(vKg).toFixed(1);
            const sv = secVals[i];
            const cySec = (sv != null && sv > 0) ? gySec(sv).toFixed(1) : null;
            const prevKg = i > 0 ? kgVals[i - 1] : vKg;
            const dotCol = matizMode === 'rpe'
              ? (rpeColorMap[getRpeNivel(p)] || 'var(--accent)')
              : (i === 0 ? 'var(--accent)' : (vKg > prevKg ? 'var(--accent-emerald)' : (vKg < prevKg ? 'var(--accent-rose)' : 'var(--accent)')));
            const kgLblY = Math.max(10, gyKg(vKg) - 7);
            let secLblY = cySec ? Math.min(ht - pB - 3, Math.max(pT + 8, Number(cySec) - 6)) : 0;
            if (cySec && Math.abs(secLblY - kgLblY) < 12) {
              secLblY = Math.min(ht - pB - 3, Number(cySec) + 12);
            }
            return `
              ${cySec ? `<circle cx="${cx}" cy="${cySec}" r="2.3" fill="${matizMode === 'rpe' ? '#F59E0B' : '#38BDF8'}" pointer-events="none" />` : ''}
              ${cySec && showKgLabel(i) ? `<text x="${cx}" y="${secLblY.toFixed(1)}" font-size="7.5" text-anchor="middle" fill="${matizMode === 'rpe' ? '#F59E0B' : '#38BDF8'}" pointer-events="none">${matizMode === 'rpe' ? sv : `${sv}r`}</text>` : ''}
              <g class="perf-pt-btn" data-action="${tapAction}" ${buildTapAttrs(p)} style="cursor: pointer;">
                <circle cx="${cx}" cy="${cy}" r="14" fill="rgba(0,0,0,0.001)" />
                <circle cx="${cx}" cy="${cy}" r="${p.isPR ? 4.6 : 3.5}" fill="${dotCol}" stroke="${p.isPR ? 'var(--bg-card)' : 'none'}" stroke-width="${p.isPR ? 1.4 : 0}" />
                ${showKgLabel(i) ? `<text x="${cx}" y="${kgLblY.toFixed(1)}" font-size="8.5" font-weight="700" text-anchor="middle" fill="var(--text-main)" pointer-events="none">${h(fmtCorto(vKg))}</text>` : ''}
              </g>
            `;
          }).join('')}
        </svg>
      `;
    };

    const ptsSlice = pts.slice(-12);
    const svgChart = renderEvolucionDualChartSVG({
      points: ptsSlice,
      getKg: getMetricVal,
      getMatizVal: p => matizKey === 'rpe' ? p.rpePromedio : (metricKey === 'volumen' ? p.totalReps : p.mejorReps),
      getRpeNivel: p => p.rpeNivel || 'sin_rpe',
      matizMode: matizKey,
      ariaLabel: `${metricLabel} matizado por ${matizKey === 'rpe' ? 'RPE' : 'repeticiones'}`,
      tapAction: 'open-detalle-ej-sesion',
      buildTapAttrs: p => `data-ejercicio-id="${h(perf.ejercicioSeleccionadoId)}" data-fecha="${h(p.fecha)}"`
    });

    const clasesSlice = (perf.clasesVolumen || []).slice(-12);
    const svgClasesDual = renderEvolucionDualChartSVG({
      points: clasesSlice,
      getKg: c => Number(c.volumen) || 0,
      getMatizVal: c => matizKey === 'rpe' ? c.rpePromedio : c.totalReps,
      getRpeNivel: c => c.rpeNivel || 'sin_rpe',
      matizMode: matizKey,
      ariaLabel: `Kg levantados por clase matizado por ${matizKey === 'rpe' ? 'RPE' : 'repeticiones'}`,
      tapAction: 'open-detalle-clase',
      buildTapAttrs: c => `data-entrenamiento-id="${h(c.id)}"`
    });

    const resEj = perf.resumenEjercicio;
    const resGlob = perf.resumenGlobalClases;
    const ejDeltaVal = resEj
      ? (metricKey === 'peso' ? resEj.deltaPesoKg : (metricKey === 'volumen' ? resEj.deltaVolumenKg : resEj.delta1RM))
      : null;
    const ejDeltaPct = resEj
      ? (metricKey === 'peso' ? resEj.deltaPesoPct : (metricKey === 'volumen' ? resEj.deltaVolumenPct : resEj.delta1RMPct))
      : null;
    const getPtDelta = p => metricKey === 'peso' ? p.deltaPesoKg : (metricKey === 'volumen' ? p.deltaVolumenKg : p.delta1RM);

    return `
      <div class="perf-dashboard">
        <div class="row-between">
          <span class="section-title">Análisis evolutivo</span>
          <div class="date-picker-row">
            ${[[30, '30 d'], [90, '90 d'], [0, 'Todo']].map(([dVal, dLbl]) => `
              <button type="button" class="chip chip-filter ${Number(evolucionPeriodoDias) === dVal ? 'active' : ''}" data-action="set-evolucion-periodo" data-dias="${dVal}">${dLbl}</button>
            `).join('')}
          </div>
        </div>

        <div class="perf-matiz-bar">
          <span class="perf-matiz-lbl">Matiz de esfuerzo:</span>
          <div class="seg seg-sm perf-matiz-seg">
            <button type="button" class="seg-btn ${matizKey === 'rpe' ? 'active' : ''}" data-action="set-evolucion-matiz" data-matiz="rpe">Por RPE</button>
            <button type="button" class="seg-btn ${matizKey === 'reps' ? 'active' : ''}" data-action="set-evolucion-matiz" data-matiz="reps">Por repes</button>
          </div>
        </div>

        <div class="perf-kpi-grid">
          <div class="perf-kpi">
            <span>Sesiones</span>
            <strong>${perf.sesiones}</strong>
            <small>Constancia ${perf.consistenciaPct}%</small>
          </div>
          <div class="perf-kpi">
            <span>Volumen</span>
            <strong>${Math.round(perf.volumenKg).toLocaleString('es-AR')} kg</strong>
            <small>${perf.volumenDeltaPct != null ? `${perf.volumenDeltaPct >= 0 ? '+' : ''}${perf.volumenDeltaPct}% vs previo` : 'Sin período previo'}</small>
          </div>
          <div class="perf-kpi">
            <span>RPE medio</span>
            <strong>${perf.rpePromedio != null ? perf.rpePromedio : '—'}</strong>
            <small>${perf.rpePromedio != null ? 'Esfuerzo percibido' : 'Cargá RPE en series'}</small>
          </div>
          <div class="perf-kpi">
            <span>Energía</span>
            <strong>${perf.readinessPromedio != null ? `${perf.readinessPromedio}/5` : '—'}</strong>
            <small>Bienestar promedio</small>
          </div>
        </div>

        ${clasesSlice.length > 0 ? `
          <div class="card card-flat chart-card" style="gap: 8px;">
            <div class="row-between" style="gap: 6px; flex-wrap: wrap;">
              <div>
                <span class="section-title">Kg levantados por clase</span>
                <small style="display: block; font-size: 11px; color: var(--text-dim);">Crecimiento o decrecimiento · ${matizKey === 'rpe' ? 'matiz RPE' : 'matiz repes'}</small>
              </div>
              ${resGlob && resGlob.clases >= 2 ? renderTrendBadge(resGlob.deltaVolKg, resGlob.deltaVolPct, 'kg') : ''}
            </div>
            ${svgClasesDual}
            <div class="perf-legend">
              <span><i class="lg-dot lg-up"></i> Sube kg</span>
              <span><i class="lg-dot lg-down"></i> Baja kg</span>
              ${matizKey === 'rpe'
                ? `<span><i class="lg-dash lg-rpe"></i> RPE medio${resGlob && !resGlob.sesionesConRpe ? ' (sin RPE)' : ''}</span>`
                : `<span><i class="lg-dash lg-reps"></i> Repes totales</span>`}
            </div>
            <small style="font-size: 11px; color: var(--text-dim); text-align: center;">Tocá cualquier punto para ver el detalle de la clase</small>
          </div>
        ` : ''}

        <div class="card card-flat" style="gap: 10px;">
          <div class="row-between" style="gap: 6px; flex-wrap: wrap;">
            <div style="min-width: 0;">
              <span class="section-title">${h(metricLabel)}</span>
              ${ejSelected ? `<span class="section-meta" style="margin-left: 6px;">PR ${Math.round(ejSelected.pr1RM)} kg</span>` : ''}
            </div>
            <div style="display: flex; align-items: center; gap: 6px;">
              ${resEj && resEj.sesiones >= 2 ? renderTrendBadge(ejDeltaVal, ejDeltaPct, 'kg') : ''}
              ${perf.ejercicioSeleccionadoId ? `<button type="button" class="btn-link" data-action="open-detalle-ej-historico" data-ejercicio-id="${h(perf.ejercicioSeleccionadoId)}" style="font-size: 12px; padding: 0;">Ver ficha</button>` : ''}
            </div>
          </div>
          ${perf.ejerciciosDisponibles.length === 0 ? `
            <p class="empty-hint">Todavía no hay series registradas en este período.</p>
          ` : `
            <input type="text" id="evolucion-ej-filter" class="form-input" value="${h(evolucionEjFiltro)}" placeholder="Filtrar ejercicio (ej. press banco)" data-action="filter-evolucion-ej" autocomplete="off">
            ${ejsFiltrados.length === 0 ? `
              <p class="empty-hint">Ningún ejercicio coincide con "${h(evolucionEjFiltro)}".</p>
            ` : `
              <select class="form-input" data-change="select-evolucion-ej" aria-label="Elegir ejercicio para ver evolución">
                ${ejsFiltrados.map(e => `
                  <option value="${h(e.id)}" ${e.id === perf.ejercicioSeleccionadoId ? 'selected' : ''}>${h(e.nombre)} (${e.sesiones} ses.)</option>
                `).join('')}
              </select>
              <div class="seg seg-sm perf-metric-seg">
                <button type="button" class="seg-btn ${metricKey === '1rm' ? 'active' : ''}" data-action="set-evolucion-metric" data-metric="1rm">1RM est.</button>
                <button type="button" class="seg-btn ${metricKey === 'peso' ? 'active' : ''}" data-action="set-evolucion-metric" data-metric="peso">Peso máx.</button>
                <button type="button" class="seg-btn ${metricKey === 'volumen' ? 'active' : ''}" data-action="set-evolucion-metric" data-metric="volumen">Volumen</button>
              </div>
              ${resEj && resEj.lectura ? `<p class="perf-insight-box">${h(resEj.lectura)}</p>` : ''}
              ${pts.length > 0 ? `
                ${svgChart}
                <div class="perf-legend">
                  <span><i class="lg-dot lg-up"></i> Sube</span>
                  <span><i class="lg-dot lg-down"></i> Baja</span>
                  ${matizKey === 'rpe'
                    ? `<span><i class="lg-dash lg-rpe"></i> RPE${resEj && !resEj.sesionesConRpe ? ' (sin RPE)' : ''}</span>`
                    : `<span><i class="lg-dash lg-reps"></i> ${metricKey === 'volumen' ? 'Repes totales' : 'Mejor repes'}</span>`}
                </div>
                <small style="font-size: 11px; color: var(--text-dim); text-align: center;">Tocá un punto o sesión para ver sus series exactas</small>
                <div class="perf-history-mini">
                  ${pts.slice(-6).reverse().map(p => {
                    const pDelta = getPtDelta(p);
                    const deltaCls = pDelta > 0 ? 'up' : (pDelta < 0 ? 'down' : 'flat');
                    const deltaStr = pDelta === 0 ? '=' : `${pDelta > 0 ? '▲ +' : '▼ '}${fmtCorto(pDelta)}`;
                    return `
                      <button type="button" class="perf-mini-row perf-mini-btn" data-action="open-detalle-ej-sesion" data-ejercicio-id="${h(perf.ejercicioSeleccionadoId)}" data-fecha="${h(p.fecha)}">
                        <span>${h(p.fecha.split('-').reverse().join('/'))}${p.isPR ? ' · <strong>PR</strong>' : ''}</span>
                        <span class="perf-mini-right">
                          <span>${p.maxPeso} kg × ${p.mejorReps}</span>
                          ${p.rpePromedio ? `<span class="perf-rpe-pill ${h(p.rpeNivel || 'optimo')}">RPE ${p.rpePromedio}</span>` : ''}
                          <span class="perf-delta-chip ${deltaCls}">${h(deltaStr)}</span>
                          <strong>${Math.round(getMetricVal(p))} kg</strong>
                        </span>
                      </button>
                    `;
                  }).join('')}
                </div>
              ` : `<p class="empty-hint">Sin registros de este ejercicio en el período elegido.</p>`}
            `}
          `}
        </div>

        ${perf.volumenPorMusculo.length > 0 ? `
          <div class="card card-flat" style="gap: 8px;">
            <span class="section-title">Volumen por grupo muscular</span>
            <div class="perf-bars">
              ${perf.volumenPorMusculo.slice(0, 6).map(m => `
                <div class="perf-bar-row">
                  <div class="perf-bar-head">
                    <span style="text-transform: capitalize;">${h(m.grupo)}</span>
                    <span>${m.series} series · ${Math.round(m.volumen).toLocaleString('es-AR')} kg</span>
                  </div>
                  <div class="perf-bar-track"><i style="width: ${m.pct}%;"></i></div>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        ${perf.correlacionSalud ? `
          <div class="card card-flat" style="gap: 6px;">
            <span class="section-title">Bienestar vs Rendimiento</span>
            <div class="perf-corr-grid">
              <div>
                <small>Energía alta (4–5)</small>
                <strong>${perf.correlacionSalud.diasEnergiaAlta.sesiones} ses.</strong>
                <span>${perf.correlacionSalud.diasEnergiaAlta.volumenPromedio ? `${perf.correlacionSalud.diasEnergiaAlta.volumenPromedio.toLocaleString('es-AR')} kg prom.` : '—'}</span>
              </div>
              <div>
                <small>Energía baja (1–3)</small>
                <strong>${perf.correlacionSalud.diasEnergiaBaja.sesiones} ses.</strong>
                <span>${perf.correlacionSalud.diasEnergiaBaja.volumenPromedio ? `${perf.correlacionSalud.diasEnergiaBaja.volumenPromedio.toLocaleString('es-AR')} kg prom.` : '—'}</span>
              </div>
            </div>
          </div>
        ` : ''}
      </div>
    `;
  }

  // 6.3 Pestaña SALUD FÍSICA Y PSICOLÓGICA (SIMPLIFICADA, RÁPIDA, A DEMANDA Y ONE-PAGE)
  function renderSaludFormBody(state, options = {}) {
    const hoyISO = Engine.todayISO();
    const selFecha = options.fecha || draftReadiness.fecha || hoyISO;
    const origin = options.origin || 'salud';
    const showDatePicker = options.showDatePicker !== false;
    const submitAction = options.submitAction || 'submit-readiness';
    const cancelAction = options.cancelAction || null;

    const ayerDate = new Date(Date.now() - 86400000);
    const ayerISO = `${ayerDate.getFullYear()}-${String(ayerDate.getMonth() + 1).padStart(2, '0')}-${String(ayerDate.getDate()).padStart(2, '0')}`;

    const logs = (state.readinessLogs || []).filter(r => !r.deleted);
    const fotosActivas = (state.fotos || []).filter(f => !f.deleted);
    const logDeEstaFecha = logs.find(l => l.fecha === selFecha);
    const fotosDeEstaFecha = fotosActivas.filter(f => f.fecha === selFecha);

    const selEnergia = String(draftReadiness.energia || (logDeEstaFecha && logDeEstaFecha.energia) || '4');
    const selEstres = String(draftReadiness.estres || (logDeEstaFecha && logDeEstaFecha.estres) || '2');
    const selSueno = String(draftReadiness.sueno || (logDeEstaFecha && logDeEstaFecha.sueno) || '4');
    const selEstado = draftReadiness.estadoGeneral || (logDeEstaFecha ? (logDeEstaFecha.estadoGeneral || logDeEstaFecha.observacionAlumno) : 'Excelente');
    const fechaDisplay = selFecha === hoyISO ? 'Hoy' : (selFecha === ayerISO ? 'Ayer' : selFecha.split('-').reverse().join('/'));
    const submitLabel = options.submitLabel || `Guardar ${selFecha === hoyISO ? 'cómo estoy hoy' : `(${h(fechaDisplay)})`}`;

    const ESTADOS = [
      { val: 'Excelente', label: 'Genial', energia: 5, estres: 1, sueno: 5 },
      { val: 'Con energía', label: 'Bien', energia: 4, estres: 1, sueno: 4 },
      { val: 'Normal', label: 'Normal', energia: 3, estres: 2, sueno: 3 },
      { val: 'Cansado', label: 'Cansado', energia: 2, estres: 3, sueno: 2 },
      { val: 'Con molestia', label: 'Dolorido', energia: 2, estres: 4, sueno: 3 }
    ];

    return `
      <div class="card card-flat">
        <div class="row-between">
          <span class="section-title">¿Cómo estás?${logDeEstaFecha ? ' <em>guardado</em>' : ''}</span>
          ${showDatePicker ? `
            <div class="date-picker-row">
              <button type="button" class="chip chip-filter ${selFecha === hoyISO ? 'active' : ''}" data-action="set-readiness-date" data-date="${hoyISO}">Hoy</button>
              <button type="button" class="chip chip-filter ${selFecha === ayerISO ? 'active' : ''}" data-action="set-readiness-date" data-date="${ayerISO}">Ayer</button>
              <label class="chip chip-filter chip-date ${selFecha !== hoyISO && selFecha !== ayerISO ? 'active' : ''}" title="Elegir otra fecha">
                ${selFecha !== hoyISO && selFecha !== ayerISO ? h(fechaDisplay.slice(0, 5)) : renderIcon('calendar')}
                <input type="date" id="rd-fecha" value="${h(selFecha)}" max="${hoyISO}" data-action="change-readiness-date" aria-label="Elegir fecha">
              </label>
            </div>
          ` : (cancelAction ? `<button type="button" class="btn-link" data-action="${h(cancelAction)}">Ocultar</button>` : '')}
        </div>

        <div class="psico-chips" style="grid-template-columns: repeat(5, minmax(0, 1fr));">
          ${ESTADOS.map(e => `
            <button type="button" class="psico-chip ${selEstado === e.val ? 'selected' : ''}" data-action="pick-salud-estado" data-estado="${e.val}" data-energia="${e.energia}" data-estres="${e.estres}" data-sueno="${e.sueno}">${e.label}</button>
          `).join('')}
        </div>

        <div class="psico-rows">
          <div class="psico-compact-row">
            <span class="psico-compact-label">Energía</span>
            <div class="psico-chips" style="grid-template-columns: repeat(5, minmax(0, 1fr));">
              ${[1, 2, 3, 4, 5].map(v => `
                <button type="button" class="psico-chip ${Number(selEnergia) === v ? 'selected' : ''}" data-action="set-salud-metric" data-metric="energia" data-val="${v}">${v}</button>
              `).join('')}
            </div>
          </div>
          <div class="psico-compact-row">
            <span class="psico-compact-label">Estrés</span>
            <div class="psico-chips">
              <button type="button" class="psico-chip ${Number(selEstres) <= 1 ? 'selected' : ''}" data-action="set-salud-metric" data-metric="estres" data-val="1">Bajo</button>
              <button type="button" class="psico-chip ${Number(selEstres) === 2 || Number(selEstres) === 3 ? 'selected' : ''}" data-action="set-salud-metric" data-metric="estres" data-val="2">Medio</button>
              <button type="button" class="psico-chip ${Number(selEstres) >= 4 ? 'selected' : ''}" data-action="set-salud-metric" data-metric="estres" data-val="4">Alto</button>
            </div>
          </div>
          <div class="psico-compact-row">
            <span class="psico-compact-label">Sueño</span>
            <div class="psico-chips">
              <button type="button" class="psico-chip ${Number(selSueno) >= 4 ? 'selected' : ''}" data-action="set-salud-metric" data-metric="sueno" data-val="5">7 h o más</button>
              <button type="button" class="psico-chip ${Number(selSueno) === 3 ? 'selected' : ''}" data-action="set-salud-metric" data-metric="sueno" data-val="3">6 h</button>
              <button type="button" class="psico-chip ${Number(selSueno) <= 2 ? 'selected' : ''}" data-action="set-salud-metric" data-metric="sueno" data-val="2">5 h o menos</button>
            </div>
          </div>
        </div>

        <div class="psico-dual-inputs">
          <input type="text" id="rd-dolor" class="form-input" value="${h(draftReadiness.zonaDolor || '')}" placeholder="¿Alguna molestia?">
          <input type="text" id="rd-obs" class="form-input" value="${h(draftReadiness.observacionAlumno || '')}" placeholder="Nota (opcional)">
        </div>

        ${renderLocalPhotoBox(fotosDeEstaFecha, { fecha: selFecha, origin, compact: true })}

        <div style="display: flex; gap: 8px;">
          ${cancelAction ? `<button type="button" class="btn-secondary" data-action="${h(cancelAction)}" style="width: auto;">Cerrar</button>` : ''}
          <button type="button" class="btn-primary" data-action="${h(submitAction)}" style="flex: 1;">
            ${submitLabel}${submitAction === 'submit-step-psicofisico' ? ` ${renderIcon('arrowRight')}` : ''}
          </button>
        </div>
      </div>
    `;
  }

  function renderAlumnoSaludSection(state) {
    syncSaludDraftsWithState(state, Store.user);
    const diasSeleccionados = Array.isArray(draftPerfil.diasSemana) ? draftPerfil.diasSemana : [];
    const logs = (state.readinessLogs || []).filter(r => !r.deleted);
    const fotosActivas = (state.fotos || []).filter(f => !f.deleted);
    const observaciones = (state.observaciones || []).filter(o => !o.deleted);

    const hoyISO = Engine.todayISO();
    const selFecha = draftReadiness.fecha || hoyISO;
    const logDeHoy = logs.find(l => l.fecha === hoyISO);
    const fotosPorFecha = new Map();
    fotosActivas.forEach(f => {
      if (!fotosPorFecha.has(f.fecha)) fotosPorFecha.set(f.fecha, []);
      fotosPorFecha.get(f.fecha).push(f);
    });

    const cal = Engine.computeCalendarioSaludMes(state, saludCalYear, saludCalMonth);
    const hoyParts = hoyISO.split('-').map(Number);
    const esMesActual = cal.year === hoyParts[0] && cal.month === hoyParts[1];
    const blanks = Array.from({ length: cal.primerDiaSemana }, () => `<span class="cal-blank" aria-hidden="true"></span>`).join('');

    return `
      <div class="salud-scroll-view" id="salud-scroll-root">
        ${isSaludFormOpen || isEditingSaludHoy ? renderSaludFormBody(state, {
          fecha: selFecha,
          origin: 'salud',
          showDatePicker: true,
          submitAction: 'submit-readiness',
          cancelAction: 'toggle-salud-form'
        }) : `
          <button type="button" class="card card-flat salud-toggle-card" data-action="toggle-salud-form" aria-expanded="false">
            <div class="row-between" style="width: 100%;">
              <div style="text-align: left; min-width: 0; flex: 1;">
                <span class="eyebrow">${logDeHoy ? 'Salud hoy registrada' : 'Estado diario'}</span>
                <strong style="display: block; font-size: 14.5px; margin-top: 2px;">
                  ${logDeHoy
                    ? `${h(logDeHoy.estadoGeneral || 'Bien')} · Energía ${logDeHoy.energia}/5${logDeHoy.zonaDolor ? ` · ${h(logDeHoy.zonaDolor)}` : ''}`
                    : '¿Cómo estás hoy? Tocar para registrar'}
                </strong>
              </div>
              <span class="btn-secondary btn-sm" style="flex-shrink: 0;">${logDeHoy ? renderIcon('edit') : renderIcon('chevronDown')} ${logDeHoy ? 'Editar' : 'Cargar'}</span>
            </div>
          </button>
        `}

        <div class="card card-flat salud-streak-bar">
          <div class="row-between">
            <div>
              <span class="eyebrow">Tu constancia del mes</span>
              <strong style="font-size: 15px; display: block; margin-top: 2px;">${cal.diasGymMes} ${cal.diasGymMes === 1 ? 'día de gym' : 'días de gym'} · ${cal.diasSeguidosActivos} ${cal.diasSeguidosActivos === 1 ? 'día en racha' : 'días en racha'}</strong>
            </div>
            <span class="streak-pct-pill">${cal.cumplimientoPct}%</span>
          </div>
          <div class="streak-progress"><i style="width: ${cal.cumplimientoPct}%;"></i></div>
          <small class="streak-msg">${h(cal.mensajeMotivacional)}${cal.rachaSemanas > 0 ? ` · ${cal.rachaSemanas} ${cal.rachaSemanas === 1 ? 'sem.' : 'sems.'} cumpliendo meta` : ''}</small>
        </div>

        <div class="card card-flat salud-cal-card">
          <div class="cal-header">
            <button type="button" class="cal-nav-btn" data-action="nav-salud-cal-mes" data-delta="-1" aria-label="Mes anterior">${renderIcon('arrowLeft')}</button>
            <div class="cal-header-title">
              <strong>${h(cal.labelMes)}</strong>
              ${!esMesActual ? `<button type="button" class="btn-link" data-action="nav-salud-cal-mes" data-delta="0" style="font-size: 11px; padding: 0 4px;">Ir a hoy</button>` : ''}
            </div>
            <button type="button" class="cal-nav-btn" data-action="nav-salud-cal-mes" data-delta="1" aria-label="Mes siguiente">${renderIcon('arrowRight')}</button>
          </div>

          <div class="cal-weekdays" aria-hidden="true">
            <span>L</span><span>M</span><span>X</span><span>J</span><span>V</span><span>S</span><span>D</span>
          </div>

          <div class="cal-grid">
            ${blanks}
            ${cal.dias.map(d => `
              <button type="button"
                class="cal-day cal-${d.nivelColor} ${d.asistioGym ? 'has-gym' : ''} ${d.esHoy ? 'is-today' : ''} ${d.esFuturo ? 'is-future' : ''} ${d.esDiaPlanificado && !d.asistioGym && !d.esFuturo ? 'is-missed-plan' : ''}"
                data-action="open-salud-dia-modal"
                data-date="${h(d.fecha)}"
                ${d.esFuturo ? 'disabled' : ''}
                aria-label="${h(formatFechaDMY(d.fecha))}${d.asistioGym ? ', asistió al gimnasio' : ''}${d.readiness ? `, salud: ${h(d.readiness.estadoGeneral || 'registrada')}` : ''}">
                <span class="cal-num">${d.dia}</span>
                ${d.asistioGym ? `<span class="cal-check" aria-hidden="true">${renderIcon('check')}</span>` : ''}
                ${d.fotosCount > 0 ? `<span class="cal-photo-dot" aria-hidden="true"></span>` : ''}
              </button>
            `).join('')}
          </div>

          <div class="cal-legend">
            <span><i class="leg-check">${renderIcon('check')}</i> Gym</span>
            <span><i class="leg-dot leg-optimo"></i> Bien</span>
            <span><i class="leg-dot leg-moderado"></i> Regular</span>
            <span><i class="leg-dot leg-alerta"></i> Molestia</span>
            <span><i class="leg-dot leg-salud"></i> Descanso</span>
          </div>
        </div>

        <div class="seg seg-sm">
          <button type="button" class="seg-btn ${isSaludLogsOpen ? 'active' : ''}" data-action="toggle-salud-logs">Registros (${logs.length})</button>
          <button type="button" class="seg-btn ${isSaludFotosOpen ? 'active' : ''}" data-action="toggle-salud-fotos">Fotos (${fotosActivas.length})</button>
          <button type="button" class="seg-btn ${isPerfilOpen ? 'active' : ''}" data-action="toggle-perfil-collapse">Mi ficha</button>
        </div>
          ${observaciones.length > 0 ? `
            <div class="list-row" style="cursor: default;">
              <span class="list-row-icon">${renderIcon('user')}</span>
              <span class="list-row-text"><strong>Nota del profe</strong><small style="white-space: normal;">${h(observaciones[0].texto)}</small></span>
            </div>
          ` : ''}

          ${isSaludLogsOpen ? (logs.length === 0 ? `<p class="empty-hint">Todavía no guardaste ningún registro.</p>` : `
            <div class="card" style="padding: 6px 8px 6px 14px !important; gap: 0 !important;">
              ${logs.map(l => {
                const fotosDia = fotosPorFecha.get(l.fecha) || [];
                return `
                  <div class="catalog-row">
                    ${fotosDia.length > 0 ? `
                      <button type="button" class="salud-log-thumb" data-action="view-local-photo" data-foto-id="${h(fotosDia[0].id)}" title="Ver foto local de esta fecha">
                        <img src="${fotosDia[0].dataUrl}" alt="Foto del ${h(l.fecha)}">
                      </button>
                    ` : ''}
                    <div class="check-row-text">
                      <strong>${h(l.fecha.split('-').reverse().join('/'))} · energía ${l.energia}/5</strong>
                      <small>${[l.estadoGeneral, l.zonaDolor ? `molestia: ${l.zonaDolor}` : '', l.observacionAlumno && l.observacionAlumno !== l.estadoGeneral ? l.observacionAlumno : ''].filter(Boolean).map(h).join(' · ') || 'Sin notas'}</small>
                    </div>
                    <button type="button" class="btn-icon-action" data-action="set-readiness-date" data-date="${h(l.fecha)}" title="Editar">${renderIcon('edit')}</button>
                    <button type="button" class="btn-icon-action danger" data-action="delete-readiness-log" data-log-id="${h(l.id)}" title="Borrar">${renderIcon('trash')}</button>
                  </div>
                `;
              }).join('')}
            </div>
          `) : ''}

          ${isSaludFotosOpen ? `
            <div class="card card-flat" style="gap: 10px;">
              <p class="local-privacy-note" style="margin: 0;">
                ${renderIcon('lock')}
                <span><strong>Galería 100% privada y local:</strong> solo se almacena en la memoria de este teléfono. Ningún profesor, administrador ni servidor externo puede verla ni recibirla.</span>
              </p>
              ${fotosActivas.length === 0 ? `
                <p class="empty-hint">Todavía no adjuntaste ninguna foto. Podés cargar una al hacer check-in o desde la tarjeta de Salud.</p>
              ` : `
                <div class="photo-grid-local">
                  ${fotosActivas.map(f => `
                    <div class="photo-local-card">
                      <button type="button" class="photo-local-open" data-action="view-local-photo" data-foto-id="${h(f.id)}">
                        <img src="${f.dataUrl}" alt="Registro del ${h(formatFechaDMY(f.fecha))}">
                      </button>
                      <div class="photo-local-meta">
                        <span>${h(formatFechaDMY(f.fecha))}${f.hora ? ` · ${h(f.hora)}` : ''}</span>
                        <button type="button" class="btn-icon-action danger" data-action="delete-local-photo" data-foto-id="${h(f.id)}" title="Borrar foto">${renderIcon('trash')}</button>
                      </div>
                    </div>
                  `).join('')}
                </div>
              `}
            </div>
          ` : ''}

          ${isPerfilOpen ? `
            <div class="card">
              <form data-action="save-perfil-fisico" class="ficha-form">
                <div class="ficha-grid-3">
                  <div class="form-group">
                    <label class="form-label" for="pf-edad">Edad</label>
                    <input type="number" id="pf-edad" class="form-input" value="${h(draftPerfil.edad || '')}" placeholder="28" inputmode="numeric">
                  </div>
                  <div class="form-group">
                    <label class="form-label" for="pf-peso">Peso (kg)</label>
                    <input type="text" id="pf-peso" class="form-input" value="${h(draftPerfil.pesoKg || '')}" placeholder="78,5" inputmode="decimal" autocomplete="off" data-select-on-focus="1">
                  </div>
                  <div class="form-group">
                    <label class="form-label" for="pf-altura">Altura (cm)</label>
                    <input type="number" id="pf-altura" class="form-input" value="${h(draftPerfil.alturaCm || '')}" placeholder="176" inputmode="numeric">
                  </div>
                </div>

                <div class="form-group">
                  <span class="form-label">Días que entreno</span>
                  <div class="dias-grid" id="pf-dias-container">
                    ${DIAS_SEMANA.map(d => `
                      <button type="button" class="dia-btn ${diasSeleccionados.includes(d) ? 'selected' : ''}" data-action="toggle-perfil-dia" data-dia="${d}" aria-pressed="${diasSeleccionados.includes(d)}">${d.slice(0, 2)}</button>
                    `).join('')}
                  </div>
                </div>

                <div class="ficha-grid-2">
                  <div class="form-group">
                    <label class="form-label" for="pf-horario">Horario</label>
                    <input type="time" id="pf-horario" class="form-input" value="${h(draftPerfil.horarioHabitual || '19:00')}">
                  </div>
                  <div class="form-group">
                    <label class="form-label" for="pf-lesiones">Lesiones o antecedentes</label>
                    <input type="text" id="pf-lesiones" class="form-input" value="${h(draftPerfil.lesiones || '')}" placeholder="Ninguna">
                  </div>
                </div>

                <button type="button" class="btn-primary" data-action="save-perfil-fisico">Guardar ficha</button>
              </form>
            </div>
          ` : ''}
      </div>
    `;
  }

  // 6.4 Pestaña EVOLUCIÓN HISTÓRICA + FOTOS CON MARCA DE AGUA DE FECHA Y PESO
  function renderAlumnoEvolucionSection(state) {
    const entrenamientos = (state.entrenamientos || []).filter(t => !t.deleted);
    const fotos = (state.fotos || []).filter(f => !f.deleted);
    const prs = Engine.computePRs(state);
    const volumenTotalHistorico = (state.series || [])
      .filter(s => !s.deleted)
      .reduce((acc, s) => acc + Engine.computeVolumenSerie(s), 0);

    return `
      <!-- KPIs Generales -->
      <div class="pc-grid-3">
        <div class="card">
          <span class="form-label">Volumen Total Histórico</span>
          <p style="font-size: 26px; font-weight: 800; font-family: var(--font-mono); color: var(--cta-blue-light);">
            ${Math.round(volumenTotalHistorico).toLocaleString()} kg
          </p>
          <span style="font-size: 12px; color: var(--text-dim);">Calculado por Engine sobre tus series</span>
        </div>

        <div class="card">
          <span class="form-label">Sesiones Registradas</span>
          <p style="font-size: 26px; font-weight: 800; font-family: var(--font-mono); color: var(--text-main);">
            ${entrenamientos.length} entrenamientos
          </p>
          <span style="font-size: 12px; color: var(--text-dim);">Historial 100% persistente</span>
        </div>

        <div class="card">
          <span class="form-label">Ejercicios con Récord (PR)</span>
          <p style="font-size: 26px; font-weight: 800; font-family: var(--font-mono); color: var(--cta-blue-light);">
            ${Object.keys(prs).length} ejercicios
          </p>
          <span style="font-size: 12px; color: var(--text-dim);">1RM estimado por fórmula Epley</span>
        </div>
      </div>

      <!-- Gráfico de Líneas Evolutivo -->
      <div class="card">
        <h2 class="card-title" style="color: var(--text-main);">Curva Histórica de Evolución (Fuerza 1RM vs. Estrés Diario)</h2>
        ${renderGraficoEvolucionSVG(state, 'dark')}
      </div>

      <!-- Galería de Fotos con Sello de Agua Automático de Fecha y Peso -->
      <div class="card">
        <div class="card-header">
          <div>
            <span class="badge badge-neon">Sello de Agua Automático</span>
            <h2 class="card-title" style="margin-top: 4px; color: var(--text-main);">Bitácora Fotográfica con Marca de Agua de Fecha</h2>
            <p style="font-size: 12px; color: var(--text-dim);">
              Subí una foto desde tu teléfono o PC: la aplicación estampa automáticamente la marca de agua con la fecha local y tu peso corporal.
            </p>
          </div>
        </div>

        <div style="background: var(--bg-elevated); padding: 14px; border-radius: var(--radius-md); display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; align-items: end;">
          <div class="form-group">
            <label class="form-label">Peso Corporal Hoy (kg)</label>
            <input type="text" id="foto-peso-input" class="form-input" value="${h((state.perfil && state.perfil.pesoKg) || '')}" placeholder="Ej: 78,5" inputmode="decimal" autocomplete="off" data-select-on-focus="1">
          </div>
          <div class="form-group">
            <label class="form-label">Nota / Observación de la Foto</label>
            <input type="text" id="foto-nota-input" class="form-input" placeholder="Ej: Fin de semana 4, postura espalda...">
          </div>
          <div>
            <label class="btn-primary" style="cursor: pointer;">
              Seleccionar Foto y Estampar Fecha
              <input type="file" accept="image/*" style="display: none;" data-action="upload-watermarked-photo" data-target-user="">
            </label>
          </div>
        </div>

        ${fotos.length === 0 ? `
          <div style="padding: 20px; text-align: center; background: var(--bg-elevated); border-radius: var(--radius-md); color: var(--text-dim); font-size: 13px;">
            Todavía no subiste fotos a tu bitácora evolutiva.
          </div>
        ` : `
          <div class="photo-grid">
            ${fotos.map(f => `
              <div class="photo-card">
                <img src="${f.dataUrl}" alt="Foto evolutiva" />
                <div class="photo-watermark">
                  <span class="watermark-stamp">${h(f.fecha)} • ${f.pesoKg ? f.pesoKg + ' kg' : 'S/P'}</span>
                  ${f.nota ? `<p style="font-size: 11px; margin-top: 4px;">${h(f.nota)}</p>` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        `}
        </div>
      </div>
    `;
  }

  // 6.5 Pestaña CUENTA Y AJUSTES (Compacta One-Page, con slide Docente arriba en "Hola, ... / Mi cuenta")
  function renderAlumnoAjustesSection(state, user) {
    const pref = Store.getAestheticPreference();
    const themePref = Store.getThemePreference ? Store.getThemePreference() : 'dark';
    const themeLabel = themePref === 'light' ? 'Claro' : (themePref === 'system' ? 'Automático' : 'Oscuro');
    return `
      <div class="onepage-view">
        <div class="profile-card">
          <button type="button" class="profile-avatar-btn" data-action="open-perfil-modal" title="Cambiar foto de perfil">
            ${renderAvatar(user, state, 68)}
            <span class="profile-avatar-badge">${renderIcon('camera')}</span>
          </button>
          <div class="profile-info">
            <h2 class="profile-name">${h(user.displayName)}</h2>
            <span class="profile-handle">@${h(user.username)}</span>
            <button type="button" class="chip chip-code" data-action="copy-alumno-code" data-code="${h(state.codigoAlumno)}" title="Copiar mi código para el profesor">
              ${h(state.codigoAlumno)} ${renderIcon('copy')}
            </button>
          </div>
          <div style="display: flex; flex-direction: column; align-items: flex-end; gap: 6px; flex-shrink: 0;">
            ${layoutMode === 'pc' ? `
              <button type="button" class="hdr-docente-slide" data-action="toggle-vista-docente-slide" role="switch" aria-checked="false" title="Cambiar a vista Docente">
                <span class="hdr-docente-slide-lbl">Docente</span>
                <span class="switch"><i></i></span>
              </button>
            ` : ''}
            <button type="button" class="btn-secondary btn-sm" data-action="open-perfil-modal">Editar</button>
          </div>
        </div>

        <div class="settings-list onepage-scroll-list">
          <div class="list-row" style="cursor: default;">
            <span class="list-row-icon">${renderIcon('refresh')}</span>
            <span class="list-row-text">
              <strong>Compartir con mi docente</strong>
              <small>${user && user.compartirConDocente !== false ? `Activo con código ${h(state.codigoAlumno)} · Fotos locales privadas` : 'Pausado · Tu docente no recibe actualizaciones'}</small>
            </span>
            <button type="button" class="modulo-switch" data-action="toggle-share-docente" role="switch" aria-checked="${user && user.compartirConDocente !== false}" style="min-height: 28px; padding: 0;">
              <span class="switch ${user && user.compartirConDocente !== false ? 'on' : ''}"><i></i></span>
            </button>
          </div>
          ${user && user.compartirConDocente !== false ? `
            <button type="button" class="list-row" data-action="sync-alumno-now">
              <span class="list-row-icon">${renderIcon('upload')}</span>
              <span class="list-row-text"><strong>Sincronizar ahora con mi docente</strong><small>Sube tu histórico y baja cambios del profe</small></span>
              ${renderIcon('arrowRight')}
            </button>
          ` : ''}
          <button type="button" class="list-row" data-action="open-apariencia-modal">
            <span class="list-row-icon">${renderIcon('palette')}</span>
            <span class="list-row-text"><strong>Apariencia</strong><small>Tema ${themeLabel.toLowerCase()}, colores y fondo</small></span>
            <span class="list-row-swatch" style="background:${h(pref.accentColor)};"></span>
            ${renderIcon('arrowRight')}
          </button>
          <button type="button" class="list-row" data-action="open-sugerencias-modal">
            <span class="list-row-icon">${renderIcon('bulb')}</span>
            <span class="list-row-text"><strong>Sugerencias</strong><small>Contanos qué mejorar</small></span>
            ${renderIcon('arrowRight')}
          </button>
          <button type="button" class="list-row" data-action="open-share-app-modal">
            <span class="list-row-icon">${renderIcon('share')}</span>
            <span class="list-row-text"><strong>Compartir con un amigo</strong><small>Enlace e instructivo para instalarla</small></span>
            ${renderIcon('arrowRight')}
          </button>
          <button type="button" class="list-row" data-action="export-backup">
            <span class="list-row-icon">${renderIcon('download')}</span>
            <span class="list-row-text"><strong>Guardar respaldo</strong><small>Descarga tus datos en un archivo</small></span>
          </button>
          <label class="list-row">
            <span class="list-row-icon">${renderIcon('upload')}</span>
            <span class="list-row-text"><strong>Restaurar respaldo</strong><small>Cargar un archivo guardado</small></span>
            <input type="file" accept=".json" hidden data-action="import-backup">
          </label>
          <button type="button" class="list-row" data-action="check-app-update">
            <span class="list-row-icon">${renderIcon('refresh')}</span>
            <span class="list-row-text"><strong>Buscar actualización</strong><small>Versión ${APP_VERSION}</small></span>
          </button>
          <button type="button" class="list-row" data-action="open-change-pin-modal">
            <span class="list-row-icon">${renderIcon('lock')}</span>
            <span class="list-row-text"><strong>Cambiar contraseña / PIN</strong><small>Reforzá el acceso en este dispositivo</small></span>
            ${renderIcon('arrowRight')}
          </button>
          ${user && user.isAdmin ? `
            <button type="button" class="list-row" data-action="open-admin-ejercicios-modal">
              <span class="list-row-icon">${renderIcon('sliders')}</span>
              <span class="list-row-text"><strong>Ejercicios propuestos (Admin)</strong><small>Curación global de ejercicios nuevos</small></span>
              ${renderIcon('arrowRight')}
            </button>
          ` : ''}
          <button type="button" class="list-row" data-action="open-legales-modal">
            <span class="list-row-icon">${renderIcon('shield')}</span>
            <span class="list-row-text"><strong>Bases, Privacidad y Aviso Médico</strong><small>Beta v1.1 · Ley 25.326 y control de tus datos</small></span>
            ${renderIcon('arrowRight')}
          </button>
          <button type="button" class="list-row list-row-danger" data-action="logout">
            <span class="list-row-icon">${renderIcon('arrowLeft')}</span>
            <span class="list-row-text"><strong>Cerrar sesión</strong></span>
          </button>
          <p class="settings-foot">© JF Development · Fitness MiniApp</p>
        </div>
      </div>
    `;
  }

  // ==========================================
  // 7. INTERFAZ DEL DOCENTE (MÓVIL 390px + PC · HISTÓRICO Y EDICIÓN DEL DÍA)
  // ==========================================
  function getDocenteListaAlumnos(user) {
    const vinculados = Store.getAlumnosVinculados();
    if (vinculados.length > 0) return vinculados;
    // Solo la cuenta demo dedicada "profesor" cae al índice local si aún no vinculó ninguno
    if (user && user.role === 'profesor') {
      return Store.getTodosLosAlumnos().map(u => ({
        username: u.username,
        displayName: u.displayName,
        codigoAlumno: u.codigoAlumno,
        state: Store.getUserState(u.username)
      }));
    }
    return [];
  }

  function renderDocenteRosterControls(listaAlumnos, alumnoActivo, esMovil = false) {
    if (listaAlumnos.length === 0) return '';
    if (esMovil) {
      if (listaAlumnos.length <= 1) return '';
      return `
        <div class="docente-roster-strip">
          ${listaAlumnos.map(al => {
            const isSel = alumnoActivo && al.username === alumnoActivo.username;
            const lastReadiness = (al.state.readinessLogs || []).filter(r => !r.deleted)[0];
            const tieneAlerta = lastReadiness && (lastReadiness.estres >= 4 || lastReadiness.energia <= 2 || lastReadiness.dolorArticular);
            return `
              <button type="button" class="docente-roster-chip ${isSel ? 'active' : ''}" data-action="trainer-select-alumno" data-username="${h(al.username)}">
                <span class="docente-chip-name">${h(al.displayName)}</span>
                <span class="docente-chip-code">${h(al.codigoAlumno)}${tieneAlerta ? ' · !' : ''}</span>
              </button>
            `;
          }).join('')}
        </div>
      `;
    }
    return `
      <div class="pc-nav-list" style="margin-top: 8px;">
        ${listaAlumnos.map(al => {
          const isSel = alumnoActivo && al.username === alumnoActivo.username;
          const lastReadiness = (al.state.readinessLogs || []).filter(r => !r.deleted)[0];
          const tieneAlerta = lastReadiness && (lastReadiness.estres >= 4 || lastReadiness.energia <= 2 || lastReadiness.dolorArticular);
          return `
            <button type="button" class="pc-nav-btn ${isSel ? 'active' : ''}" data-action="trainer-select-alumno" data-username="${h(al.username)}" style="justify-content: space-between;">
              <div>
                <div style="font-weight: 800; font-size: 13px;">${h(al.displayName)}</div>
                <div style="font-size: 11px; font-family: var(--font-mono); opacity: 0.8;">${h(al.codigoAlumno)}</div>
              </div>
              ${tieneAlerta ? `<span class="badge badge-rose">Alerta</span>` : `<span class="badge badge-emerald">Activo</span>`}
            </button>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderDocenteHoyTab(alumnoActivo, stAlumno) {
    const sesion = Engine.getSesionDelDiaParaDocente(stAlumno, Engine.todayISO());
    const modulos = [
      { key: 'A', title: 'Fuerza A' },
      { key: 'B', title: 'Fuerza B' },
      { key: 'cierre', title: 'Cierre' },
      { key: 'activacion', title: 'Activación' },
      { key: 'movilidad', title: 'Movilidad' }
    ];
    const modulosConItems = modulos.filter(m => ((sesion.modulos && sesion.modulos[m.key]) || []).length > 0);
    const rutinasBase = (stAlumno.rutinas || []).filter(r => !r.deleted);
    const fmtDM = iso => (iso && iso.length >= 10 ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '');

    return `
      <div class="docente-hoy-wrap">
        <div class="docente-session-meta">
          <span>${sesion.enSesionActiva ? 'En sesión activa hoy' : (sesion.rutinaNombre ? `Rutina: ${h(sesion.rutinaNombre)}` : 'Sesión de hoy')}</span>
          <span>${h(formatFechaDMY(sesion.fecha))}</span>
        </div>

        ${modulosConItems.length === 0 ? `
          <div class="card card-flat" style="text-align: center; padding: 16px;">
            <p class="empty-hint" style="padding: 4px 0;">Todavía no hay ejercicios cargados para hoy. Sumá desde los botones de abajo o por rutina.</p>
          </div>
        ` : modulosConItems.map(mod => {
          const items = (sesion.modulos && sesion.modulos[mod.key]) || [];
          const filterGroup = (mod.key === 'activacion' || mod.key === 'movilidad') ? mod.key : 'todos';
          const esFuerza = mod.key === 'A' || mod.key === 'B' || mod.key === 'cierre';
          return `
            <div class="card modulo-card docente-day-section">
              <div class="row-between">
                <span class="section-title">${h(mod.title)} <em>${items.length}</em></span>
                <button type="button" class="btn-secondary btn-sm"
                  data-action="open-catalog-picker"
                  data-mode="docente-day"
                  data-bloque="${mod.key}"
                  data-filter-group="${filterGroup}"
                  data-target-username="${h(alumnoActivo.username)}">
                  ${renderIcon('plus')} Agregar
                </button>
              </div>
              <div class="docente-ej-list">
                ${items.map(item => {
                  const ejId = item.ejercicioId;
                  const sTarget = mod.key === 'activacion' || mod.key === 'movilidad' ? (item.series || 2) : (item.seriesObjetivo || 3);
                  const rTarget = mod.key === 'activacion' || mod.key === 'movilidad' ? (item.reps || '12') : (item.repsObjetivo || '8-10');
                  const pTarget = mod.key === 'movilidad' ? (item.pesoKg || 0) : (item.pesoObjetivo || 0);
                  const rpeTarget = item.rpeObjetivo != null ? Number(item.rpeObjetivo) : null;
                  const seriesHoy = Array.isArray(item.seriesHoy) ? item.seriesHoy : [];
                  const ultSerie = seriesHoy.length > 0 ? seriesHoy[seriesHoy.length - 1] : null;
                  const movId = mod.key === 'movilidad' && !item.esSesionItem ? (item.id || '') : '';
                  const ultSes = item.ultimaSesion || null;
                  return `
                    <div class="docente-ej-row">
                      <div class="docente-ej-info">
                        <strong>${h(item.nombre)}${item.esMancuernaBilateral ? ' <em class="docente-ej-cu">(c/u)</em>' : ''}</strong>
                        <small>${String(rTarget).includes('×') ? h(String(rTarget)) : `${sTarget} × ${h(String(rTarget))}`}${pTarget > 0 ? ` · ${pTarget} kg` : ''}${rpeTarget ? ` · RPE ${rpeTarget}` : ''}</small>
                        ${esFuerza ? (ultSes ? `
                          <small class="docente-ej-ref">Ant (${h(fmtDM(ultSes.fecha))}): <strong>${ultSes.mejorPeso} kg × ${ultSes.mejorReps}</strong>${ultSes.rpePromedio != null ? ` · RPE ${ultSes.rpePromedio}` : ''}</small>
                        ` : (seriesHoy.length === 0 ? `<small class="docente-ej-ref muted">Sin historial previo</small>` : '')) : ''}
                        ${item.notas ? `<small class="docente-ej-nota">Nota: ${h(item.notas)}</small>` : ''}
                        ${ultSerie ? `
                          <span class="docente-done-tag">Hoy: ${seriesHoy.length} × ${ultSerie.pesoKg} kg × ${ultSerie.reps}${ultSerie.rpe ? ` · RPE ${ultSerie.rpe}` : ''}</span>
                        ` : (item.completado ? `<span class="docente-done-tag">✓ Hecho</span>` : '')}
                      </div>
                      <div class="docente-ej-actions">
                        ${esFuerza ? `
                          <button type="button" class="btn-icon-action"
                            data-action="open-detalle-ej-historico"
                            data-ejercicio-id="${h(ejId)}"
                            title="Historial peso, RPE y repes">${renderIcon('chart')}</button>
                        ` : `
                          <button type="button" class="btn-eye-icon"
                            data-action="view-ejercicio"
                            data-ejercicio-id="${h(ejId)}"
                            title="Ver técnica">${renderIcon('eye')}</button>
                        `}
                        <button type="button" class="btn-icon-action"
                          data-action="open-docente-edit-ej-dia"
                          data-target-username="${h(alumnoActivo.username)}"
                          data-ejercicio-id="${h(ejId)}"
                          data-mov-id="${h(movId)}"
                          data-bloque="${h(mod.key)}"
                          data-nombre="${h(item.nombre)}"
                          data-series="${h(String(sTarget))}"
                          data-reps="${h(String(rTarget))}"
                          data-peso="${h(String(pTarget))}"
                          data-rpe="${h(rpeTarget != null ? String(rpeTarget) : '')}"
                          data-notas="${h(item.notas || '')}"
                          title="Editar carga, repes y RPE">${renderIcon('edit')}</button>
                        <button type="button" class="btn-icon-action danger"
                          data-action="docente-remove-ej-dia"
                          data-target-username="${h(alumnoActivo.username)}"
                          data-ejercicio-id="${h(ejId)}"
                          data-mov-id="${h(movId)}"
                          data-bloque="${h(mod.key)}"
                          title="Quitar del día">${renderIcon('x')}</button>
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>
            </div>
          `;
        }).join('')}

        <div class="docente-quick-add-box">
          <span class="docente-quick-add-lbl">Sumar ejercicio hoy a:</span>
          <div class="docente-quick-add-row">
            ${modulos.map(mod => {
              const fg = (mod.key === 'activacion' || mod.key === 'movilidad') ? mod.key : 'todos';
              return `
                <button type="button" class="chip chip-filter"
                  data-action="open-catalog-picker"
                  data-mode="docente-day"
                  data-bloque="${mod.key}"
                  data-filter-group="${fg}"
                  data-target-username="${h(alumnoActivo.username)}">+ ${h(mod.title)}</button>
              `;
            }).join('')}
          </div>
        </div>

        <button type="button" class="btn-secondary btn-sm docente-rutinas-toggle" data-action="toggle-docente-rutinas-base" style="width: 100%; justify-content: space-between;">
          <span>Rutinas base (${rutinasBase.length})</span>
          <span>${docenteShowRutinasBase ? 'Ocultar' : 'Ver / editar'}</span>
        </button>

        ${docenteShowRutinasBase ? renderDocenteRutinasTab(alumnoActivo, stAlumno) : ''}
      </div>
    `;
  }

  function renderDocenteHistItemsHtml(allHist, filtroRaw = '') {
    const normTxt = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const filtroNorm = normTxt(filtroRaw).trim();
    const filtrados = filtroNorm
      ? allHist.filter(e => normTxt(e.nombre).includes(filtroNorm) || normTxt(e.grupoMuscular).includes(filtroNorm))
      : allHist.slice(0, 6);
    const fmtDM = iso => (iso && iso.length >= 10 ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '');

    if (filtrados.length === 0) {
      return `<p class="empty-hint">Sin ejercicios que coincidan con "${h(filtroRaw)}".</p>`;
    }
    return `
      <div class="docente-hist-list">
        ${filtrados.map(ej => `
          <div class="docente-hist-row">
            <button type="button" class="docente-hist-main" data-action="open-detalle-ej-historico" data-ejercicio-id="${h(ej.id)}">
              <strong>${h(ej.nombre)}${ej.esMancuernaBilateral ? ' <em class="docente-ej-cu">(c/u)</em>' : ''}</strong>
              <small>
                Últ (${h(fmtDM(ej.ultimaFecha))}): <strong>${ej.ultimoPeso} kg × ${ej.ultimasReps}</strong>
                ${ej.ultimoRpe != null ? ` · RPE ${ej.ultimoRpe}` : (ej.rpePromedio != null ? ` · RPE med ${ej.rpePromedio}` : '')}
                · 1RM ${ej.mejor1RM} kg
              </small>
            </button>
            <button type="button" class="chip chip-filter" data-action="jump-evolucion-ej" data-ejercicio-id="${h(ej.id)}" title="Ver curva evolutiva">Curva</button>
          </div>
        `).join('')}
      </div>
      ${!filtroNorm && allHist.length > 6 ? `<small style="font-size: 11px; color: var(--text-dim); text-align: center; display: block; margin-top: 6px;">Mostrando los 6 más recientes. Escribí arriba para buscar entre ${allHist.length}.</small>` : ''}
    `;
  }

  function renderDocenteEvolutivoTab(alumnoActivo, stAlumno, resumen) {
    const allHist = (resumen && Array.isArray(resumen.ejerciciosHistorial)) ? resumen.ejerciciosHistorial : [];

    return `
      <div class="docente-hoy-wrap">
        <div class="card card-flat" style="gap: 8px;">
          <div class="row-between">
            <span class="section-title">Historial rápido por ejercicio</span>
            <span class="section-meta">${allHist.length} realizados</span>
          </div>
          ${allHist.length === 0 ? `
            <p class="empty-hint">El alumno todavía no registró series para calcular peso, RPE ni repes.</p>
          ` : `
            <input type="text" id="docente-ej-hist-filter" class="form-input" value="${h(docenteEjHistFiltro)}" placeholder="Buscar ejercicio (peso, RPE, repes)..." data-action="filter-docente-hist-ej" autocomplete="off">
            <div id="docente-hist-results">
              ${renderDocenteHistItemsHtml(allHist, docenteEjHistFiltro)}
            </div>
          `}
        </div>

        ${renderPerformanceDashboard(stAlumno)}
      </div>
    `;
  }

  function renderAsistenciaDotHeatmapSVG(mapaAnual) {
    if (!mapaAnual || !Array.isArray(mapaAnual.anios) || mapaAnual.anios.length === 0) return '';
    const cellStep = 6.4;
    const padL = 2;
    const padT = 13;
    const dotR = 2.35;

    return `
      <div class="docente-heatmap-wrap">
        ${mapaAnual.anios.map((anio, idx) => {
          const w = Math.ceil(anio.numCols * cellStep + padL * 2);
          const ht = Math.ceil(padT + 7 * cellStep + 2);
          return `
            <div class="docente-heatmap-year">
              <div class="docente-heatmap-head">
                <strong>${anio.year}</strong>
                <span>${anio.totalDias} ${anio.totalDias === 1 ? 'día' : 'días'}</span>
              </div>
              <svg viewBox="0 0 ${w} ${ht}" class="docente-heatmap-svg" role="img" aria-label="Mapa anual de asistencia ${anio.year}: ${anio.totalDias} días entrenados">
                ${anio.meses.map(m => {
                  const mx = (padL + m.col * cellStep).toFixed(1);
                  return `<text x="${mx}" y="9" font-size="8.2" font-weight="600" fill="var(--text-dim)">${h(m.label)}</text>`;
                }).join('')}
                ${anio.celdas.map(c => {
                  const cx = (padL + c.col * cellStep + cellStep / 2).toFixed(1);
                  const cy = (padT + c.row * cellStep + cellStep / 2).toFixed(1);
                  const fill = c.asistio
                    ? 'var(--heatmap-active)'
                    : (c.esFuturo ? 'var(--heatmap-future)' : 'var(--heatmap-rest)');
                  const hoyStroke = c.esHoy && !c.asistio ? ' stroke="var(--text-dim)" stroke-width="0.7"' : '';
                  const lblEstado = c.asistio ? 'Entrenamiento' : (c.esFuturo ? 'Próximo' : 'Descanso');
                  return `<circle cx="${cx}" cy="${cy}" r="${dotR}" fill="${fill}"${hoyStroke}><title>${h(formatFechaDMY(c.fecha))} · ${lblEstado}</title></circle>`;
                }).join('')}
              </svg>
              ${idx === 0 ? `
                <div class="docente-heatmap-legend">
                  <span><i class="hm-dot hm-rest"></i> Descanso</span>
                  <span><i class="hm-dot hm-active"></i> Entrenamiento</span>
                </div>
              ` : ''}
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderDocenteSeguimientoTab(alumnoActivo, stAlumno, resumen) {
    const mapaAnual = Engine.computeMapaAnualAsistencia(stAlumno, Engine.todayISO());
    const asist = resumen.asistencia;
    const rend = resumen.rendimiento;
    const obsAlumno = resumen.observacionesAlumno || [];
    const obsDoc = resumen.observacionesDocente || [];
    const fmtDM = iso => (iso && iso.length >= 10 ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '');

    return `
      <div class="docente-hoy-wrap">
        <div class="card card-flat" style="gap: 8px;">
          <div class="row-between">
            <span class="section-title">Frecuencia de asistencia</span>
            <span class="badge badge-blue">${asist.cumplimientoMesPct}% meta</span>
          </div>
          <div class="docente-seg-kpis">
            <div><strong>${asist.clasesSemanaActual}/${asist.metaSemanal}</strong><span>esta semana</span></div>
            <div><strong>${asist.diasMes}</strong><span>días en mes</span></div>
            <div><strong>${asist.rachaSemanas}s</strong><span>racha</span></div>
            <div><strong>${rend.consistenciaPct}%</strong><span>constancia 30d</span></div>
          </div>
          <p style="font-size: 12px; color: var(--text-muted); line-height: 1.45;">
            Días: <strong>${asist.diasPlanificados.length > 0 ? asist.diasPlanificados.map(h).join(', ') : 'A definir'}</strong> ·
            Horario: <strong>${h(stAlumno.perfil.horarioHabitual || '19:00')} hs</strong> ·
            Peso ${h(stAlumno.perfil.pesoKg || '—')} kg · Altura ${h(stAlumno.perfil.alturaCm || '—')} cm
          </p>
          ${stAlumno.perfil.lesiones ? `<p style="font-size: 12px; color: var(--accent-rose); font-weight: 700;">Antecedentes: ${h(stAlumno.perfil.lesiones)}</p>` : ''}
        </div>

        <div class="card card-flat docente-heatmap-card" style="gap: 8px;">
          <div class="row-between">
            <span class="section-title">Periodicidad en el gimnasio</span>
            <span class="section-meta">${mapaAnual.totalHistorico} ${mapaAnual.totalHistorico === 1 ? 'entreno' : 'entrenos'}</span>
          </div>
          ${renderAsistenciaDotHeatmapSVG(mapaAnual)}
        </div>

        <div class="card card-flat" style="gap: 8px;">
          <div class="row-between">
            <span class="section-title">Observaciones cargadas por el alumno</span>
            <span class="section-meta">${obsAlumno.length}</span>
          </div>
          ${obsAlumno.length === 0 ? `<p class="empty-hint">El alumno no cargó comentarios ni reportes todavía.</p>` : `
            <div class="docente-obs-feed">
              ${obsAlumno.slice(0, 12).map(o => `
                <div class="docente-obs-card ${o.tieneAlerta ? 'is-alert' : ''}">
                  <div class="row-between" style="font-size: 11px;">
                    <strong>${h(fmtDM(o.fecha))} · ${o.tipo === 'salud' ? 'Salud' : h(o.nombreClase || 'Sesión')}</strong>
                    <span style="color: var(--text-dim);">${o.tipo === 'salud' ? `Energía ${o.energia}/5 · Estrés ${o.estres}/5` : 'Nota de sesión'}</span>
                  </div>
                  ${o.zonaDolor ? `<p style="font-size: 12px; color: var(--accent-rose); font-weight: 700; margin-top: 2px;">Molestia / dolor: ${h(o.zonaDolor)}</p>` : ''}
                  ${o.texto ? `<p style="font-size: 12.5px; color: var(--text-main); margin-top: 2px;">"${h(o.texto)}"</p>` : (o.estadoGeneral ? `<p style="font-size: 12px; color: var(--text-muted); margin-top: 2px;">Estado: ${h(o.estadoGeneral)}</p>` : '')}
                </div>
              `).join('')}
            </div>
          `}
        </div>

        <div class="card card-flat" style="gap: 8px;">
          <span class="section-title">Indicaciones del docente</span>
          <form data-action="trainer-add-observacion" data-target-username="${h(alumnoActivo.username)}" style="display: flex; flex-direction: column; gap: 8px;">
            <select id="trainer-obs-cat" class="form-input">
              <option value="Ajuste Biomecánico">Ajuste Biomecánico</option>
              <option value="Alerta Clínica">Alerta Clínica</option>
              <option value="Planificación de Carga">Planificación de Carga</option>
              <option value="Nutrición / Descanso">Nutrición / Descanso</option>
            </select>
            <input type="text" id="trainer-obs-text" class="form-input" placeholder="Indicaciones para el alumno..." required>
            <button type="submit" class="btn-primary btn-sm">+ Guardar indicación</button>
          </form>
          ${obsDoc.length === 0 ? `<p class="empty-hint">Sin indicaciones todavía.</p>` : obsDoc.slice(0, 6).map(o => `
            <div class="timeline-item">
              <div class="row-between" style="font-size: 11px; color: var(--text-dim);">
                <strong>${h(o.autor)} · ${h(o.categoria)}</strong>
                <span>${h(o.fecha)} ${h(o.hora)}</span>
              </div>
              <p style="font-size: 12.5px; margin-top: 3px;">${h(o.texto)}</p>
            </div>
          `).join('')}
        </div>

        <p class="local-privacy-note" style="margin: 0;">
          ${renderIcon('lock')}
          <span>Las fotos personales del alumno son 100% privadas en su teléfono y nunca se muestran al docente.</span>
        </p>
      </div>
    `;
  }

  function renderDocenteRutinasTab(alumnoActivo, stAlumno) {
    const rutinas = (stAlumno.rutinas || []).filter(r => !r.deleted);
    return `
      <div class="docente-hoy-wrap">
        <div class="row-between">
          <h3 class="card-title">Rutinas (${rutinas.length})</h3>
          <button type="button" class="btn-primary btn-sm" data-action="open-rutina-builder" data-target-username="${h(alumnoActivo.username)}">
            ${renderIcon('plus')} Nueva rutina
          </button>
        </div>
        ${rutinas.length === 0 ? `
          <div class="card card-flat" style="text-align: center; padding: 20px;">
            <p class="empty-hint">Todavía no tiene rutinas base. Podés crearle una o editarle directo el módulo <strong>Hoy</strong>.</p>
          </div>
        ` : rutinas.map(r => `
          <div class="card rutina-card">
            <div class="row-between">
              <div class="rutina-row-text">
                <strong>${h(r.nombre)}</strong>
                <small>${(r.dias || []).map(d => h(d.slice(0, 3))).join(' · ')}${(r.dias || []).length ? ' · ' : ''}${h(r.horario || '19:00')} hs</small>
              </div>
              <div class="row-gap">
                <button type="button" class="btn-secondary btn-sm" data-action="open-catalog-picker" data-mode="append-to-rutina" data-rutina-id="${h(r.id)}" data-target-username="${h(alumnoActivo.username)}">+ Ej.</button>
                <button type="button" class="btn-icon-action" data-action="edit-rutina" data-rutina-id="${h(r.id)}" data-target-username="${h(alumnoActivo.username)}" title="Editar">${renderIcon('edit')}</button>
                <button type="button" class="btn-icon-action danger" data-action="delete-rutina" data-rutina-id="${h(r.id)}" data-target-username="${h(alumnoActivo.username)}" title="Borrar">${renderIcon('trash')}</button>
              </div>
            </div>
            ${(r.ejercicios || []).length === 0 ? '' : `
              <div class="rutina-ej-list">
                ${r.ejercicios.map((re, idx) => {
                  const ej = (stAlumno.ejercicios || []).find(e => e.id === re.ejercicioId)
                    || Engine.CATALOGO_EJERCICIOS.find(e => e.id === re.ejercicioId)
                    || { nombre: re.nombre || re.ejercicioId };
                  return `
                    <div class="rutina-ej">
                      <button type="button" class="rutina-ej-name" data-action="view-ejercicio" data-ejercicio-id="${h(re.ejercicioId)}">${idx + 1}. ${h(ej.nombre)}</button>
                      <span class="rutina-ej-meta">${re.seriesObjetivo}×${h(re.repsObjetivo)}</span>
                      <button type="button" class="rutina-ej-x" data-action="remove-ej-from-rutina" data-rutina-id="${h(r.id)}" data-index="${idx}" data-target-username="${h(alumnoActivo.username)}" title="Quitar">${renderIcon('x')}</button>
                    </div>
                  `;
                }).join('')}
              </div>
            `}
          </div>
        `).join('')}
      </div>
    `;
  }

  function renderDocenteAlumnoWorkspace(alumnoActivo, stAlumno, isMobile = false) {
    if (!alumnoActivo || !stAlumno) {
      return `
        <div class="card docente-empty-card">
          <h2 style="font-size: 17px;">Vinculá un alumno por código</h2>
          <p class="empty-hint" style="padding: 4px 0 8px;">Pedile su código único (ej: <strong>GYM-1024</strong>) para ver su histórico y editar sus ejercicios del día.</p>
          <form data-action="trainer-link-alumno" style="display: flex; flex-direction: column; gap: 8px; text-align: left;">
            <input type="text" id="trainer-code-input" class="form-input" placeholder="Código ej: GYM-1024" required style="font-family: var(--font-mono); font-weight: 800; text-transform: uppercase;">
            <input type="text" id="trainer-name-input" class="form-input" placeholder="Nombre del alumno (opcional)">
            <button type="submit" class="btn-primary">Vincular alumno</button>
          </form>
        </div>
      `;
    }

    const resumen = Engine.computeResumenDocenteAlumno(stAlumno, Engine.todayISO());
    const asist = resumen.asistencia;
    const rend = resumen.rendimiento;
    const ultRead = resumen.ultimoReadiness;
    const ultObsAlumno = (resumen.observacionesAlumno || [])[0] || null;

    // Compatibilidad con tabs heredados
    const tabNorm = docenteSubTab === 'hoy'
      ? 'sesion'
      : (docenteSubTab === 'historico'
        ? 'evolutivo'
        : (docenteSubTab === 'salud' || docenteSubTab === 'rutinas' ? 'seguimiento' : docenteSubTab));

    const updatedTxt = stAlumno.updatedAt ? new Date(stAlumno.updatedAt).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : '';
    let tabBody = '';
    if (tabNorm === 'evolutivo') {
      tabBody = renderDocenteEvolutivoTab(alumnoActivo, stAlumno, resumen);
    } else if (tabNorm === 'seguimiento') {
      tabBody = renderDocenteSeguimientoTab(alumnoActivo, stAlumno, resumen);
    } else {
      tabBody = renderDocenteHoyTab(alumnoActivo, stAlumno);
    }

    const asistSub = `${asist.diasMes} en mes${asist.rachaSemanas >= 2 ? ` · ${asist.rachaSemanas}s racha` : ''}`;
    const rendMain = rend.volumenDeltaPct != null
      ? `${rend.volumenDeltaPct >= 0 ? '+' : ''}${rend.volumenDeltaPct}% vol.`
      : `${rend.sesiones30d} cl. (30d)`;
    const rendSub = rend.rpePromedio30d != null
      ? `RPE ${rend.rpePromedio30d}`
      : `Const. ${rend.consistenciaPct}%`;
    const estadoMain = asist.diasDesdeUltimaClase === 0
      ? 'Hoy entrenó'
      : (asist.diasDesdeUltimaClase != null ? `Hace ${asist.diasDesdeUltimaClase} d` : 'Sin clases');
    const estadoSub = ultRead
      ? (ultRead.zonaDolor ? `Dolor: ${ultRead.zonaDolor}` : `Energía ${ultRead.energia}/5`)
      : 'Sin reporte';
    const fmtDM = iso => (iso && iso.length >= 10 ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '');

    return `
      <div class="docente-workspace ${isMobile ? 'docente-workspace-mobile docente-main-scroll' : ''}">
        <div class="docente-alumno-head">
          <div style="min-width: 0;">
            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
              <strong style="font-size: 16px;">${h(alumnoActivo.displayName)}</strong>
              <span class="badge badge-blue" style="font-family: var(--font-mono); font-size: 11px;">${h(stAlumno.codigoAlumno)}</span>
            </div>
            <small style="color: var(--text-dim); font-size: 11.5px;">${docenteSyncStatus || (updatedTxt ? `Última act. ${updatedTxt}` : 'Sincronizado por código')}</small>
          </div>
          <div class="row-gap">
            <button type="button" class="btn-secondary btn-sm" data-action="docente-refresh-alumno" data-username="${h(alumnoActivo.username)}" data-code="${h(stAlumno.codigoAlumno)}" title="Traer últimos datos de la nube">
              ${renderIcon('refresh')} Sync
            </button>
            <button type="button" class="btn-icon-action danger" data-action="docente-unlink-alumno" data-username="${h(alumnoActivo.username)}" title="Desvincular alumno">
              ${renderIcon('x')}
            </button>
          </div>
        </div>

        <div class="docente-kpi-strip">
          <div class="docente-kpi-item">
            <span class="docente-kpi-lbl">Asistencia</span>
            <strong>${asist.clasesSemanaActual}/${asist.metaSemanal} sem.</strong>
            <small>${h(asistSub)}</small>
          </div>
          <div class="docente-kpi-item">
            <span class="docente-kpi-lbl">Rendimiento</span>
            <strong>${h(rendMain)}</strong>
            <small>${h(rendSub)}</small>
          </div>
          <div class="docente-kpi-item ${ultRead && ultRead.tieneAlerta ? 'is-alert' : ''}">
            <span class="docente-kpi-lbl">Estado</span>
            <strong>${h(estadoMain)}</strong>
            <small>${h(estadoSub)}</small>
          </div>
        </div>

        ${ultObsAlumno ? `
          <button type="button" class="docente-obs-banner ${ultObsAlumno.tieneAlerta ? 'is-alert' : ''}" data-action="docente-set-tab" data-tab="seguimiento">
            <span class="docente-obs-banner-lbl">Obs. alumno (${h(fmtDM(ultObsAlumno.fecha))}):</span>
            <span class="docente-obs-banner-txt">${h(ultObsAlumno.zonaDolor ? `${ultObsAlumno.zonaDolor}${ultObsAlumno.texto ? ` · ${ultObsAlumno.texto}` : ''}` : (ultObsAlumno.texto || ultObsAlumno.estadoGeneral || ''))}</span>
          </button>
        ` : ''}

        <div class="docente-subtabs" role="tablist">
          ${[
            ['sesion', 'Sesión'],
            ['evolutivo', 'Evolutivo'],
            ['seguimiento', 'Seguimiento']
          ].map(([k, lbl]) => `
            <button type="button" class="onepage-tab-btn ${tabNorm === k ? 'active' : ''}" data-action="docente-set-tab" data-tab="${k}" role="tab" aria-selected="${tabNorm === k}">${lbl}</button>
          `).join('')}
        </div>

        <div class="docente-tab-panel">
          ${tabBody}
        </div>
      </div>
    `;
  }

  function renderDocentePhoneLayout(user) {
    const listaAlumnos = getDocenteListaAlumnos(user);
    if (!selectedAlumnoUsername && listaAlumnos.length > 0) {
      selectedAlumnoUsername = listaAlumnos[0].username;
    }
    const alumnoActivo = listaAlumnos.find(a => a.username === selectedAlumnoUsername) || listaAlumnos[0] || null;
    const stAlumno = alumnoActivo ? Store.getUserState(alumnoActivo.username) : null;

    return `
      <div class="layout-phone-shell docente-no-nav">
        <header class="app-header">
          <div class="hdr-profile" style="cursor: default;">
            ${renderAvatar(user, Store.getState(), 38)}
            <span class="hdr-text">
              <span class="hdr-kicker">Vista Docente</span>
              <span class="hdr-title">${alumnoActivo ? h(nombreCorto(alumnoActivo)) : 'Mis alumnos'}</span>
            </span>
          </div>
          <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0;">
            <button type="button" class="btn-secondary btn-sm" data-action="open-link-alumno-modal" style="min-height: 32px; padding: 0 9px; font-size: 12px !important;">
              ${renderIcon('plus')} Cód.
            </button>
            <button type="button" class="hdr-docente-slide on" data-action="toggle-vista-docente-slide" role="switch" aria-checked="true" title="Volver a Mi entreno">
              <span class="hdr-docente-slide-lbl">Docente</span>
              <span class="switch on"><i></i></span>
            </button>
          </div>
        </header>

        <main class="view-container" style="flex: 1;">
          <div class="onepage-view">
            ${renderDocenteRosterControls(listaAlumnos, alumnoActivo, true)}
            ${renderDocenteAlumnoWorkspace(alumnoActivo, stAlumno, true)}
          </div>
          ${renderJFCopyrightSeal()}
        </main>
      </div>
    `;
  }

  function renderDocentePCLayout(user) {
    const listaAlumnos = getDocenteListaAlumnos(user);
    if (!selectedAlumnoUsername && listaAlumnos.length > 0) {
      selectedAlumnoUsername = listaAlumnos[0].username;
    }
    const alumnoActivo = listaAlumnos.find(a => a.username === selectedAlumnoUsername) || listaAlumnos[0] || null;
    const stAlumno = alumnoActivo ? Store.getUserState(alumnoActivo.username) : null;

    return `
      <div class="layout-pc-shell">
        <aside class="pc-sidebar">
          <div style="display: flex; flex-direction: column; gap: 16px;">
            ${renderAppBrand('Vista Docente')}

            <button type="button" class="hdr-docente-slide on" data-action="toggle-vista-docente-slide" role="switch" aria-checked="true" title="Volver a Mi entreno" style="align-self: flex-start;">
              <span class="hdr-docente-slide-lbl">Docente</span>
              <span class="switch on"><i></i></span>
            </button>

            <div style="background: var(--bg-elevated); border: 1px solid var(--border-subtle); padding: 12px; border-radius: var(--radius-md);">
              <label class="form-label" style="color: var(--steel-blue);">+ Vincular Alumno por Código</label>
              <p style="font-size: 11px; color: var(--text-muted); margin: 3px 0 8px;">
                Pedile a tu alumno su código único (ej: <strong>GYM-1024</strong>):
              </p>
              <form data-action="trainer-link-alumno" style="display: flex; flex-direction: column; gap: 6px;">
                <input type="text" id="trainer-code-input" class="form-input" placeholder="Código ej: GYM-1024" required style="font-family: var(--font-mono); font-weight: 800; text-transform: uppercase;">
                <input type="text" id="trainer-name-input" class="form-input" placeholder="Nombre (opcional)">
                <button type="submit" class="btn-primary" style="min-height: 38px;">Vincular Cuenta</button>
              </form>
            </div>

            <div>
              <span class="form-label">Alumnos (${listaAlumnos.length})</span>
              ${renderDocenteRosterControls(listaAlumnos, alumnoActivo, false)}
            </div>

            <button type="button" class="pc-nav-btn" data-action="open-sugerencias-modal">
              ${renderIcon('bulb')}<span>Sugerencias</span>
            </button>
            ${renderThemeSelector()}
          </div>

          <div style="border-top: 1px solid var(--border-subtle); padding-top: 12px; font-size: 12px; color: var(--text-muted);">
            <div>Sesión: <strong>${h(user ? user.displayName : 'Docente')}</strong></div>
            <button type="button" data-action="logout" style="color: var(--accent-rose); font-weight: 800; margin-top: 6px;">Cerrar Sesión</button>
            ${renderJFCopyrightSeal()}
          </div>
        </aside>

        <main class="pc-main-workspace">
          ${renderDocenteAlumnoWorkspace(alumnoActivo, stAlumno, false)}
        </main>
      </div>
    `;
  }
  const renderTrainerPCInterface = () => renderDocentePCLayout(Store.user);

  // ==========================================
  // 8. CONTENEDORES DE LAYOUT (TELÉFONO vs PC ALUMNO)
  // ==========================================

  function renderTraineePhoneLayout(state, user) {
    let content = '';
    if (activeTab === 'hoy') content = renderAlumnoHoySection(state, user);
    else if (activeTab === 'rutinas') content = renderAlumnoRutinasSection(state);
    else if (activeTab === 'historico' || activeTab === 'evolucion') content = renderAlumnoHistoricoSection(state, user);
    else if (activeTab === 'salud') content = renderAlumnoSaludSection(state);
    else content = renderAlumnoAjustesSection(state, user);

    return `
      <div class="layout-phone-shell">
        <header class="app-header">
          <button type="button" class="hdr-profile" data-action="switch-tab" data-tab="ajustes" title="Mi cuenta">
            ${renderAvatar(user, state, 38)}
            <span class="hdr-text">
              <span class="hdr-kicker">${activeTab === 'hoy' ? h(fechaLarga(Engine.todayISO())) : `Hola, ${h(nombreCorto(user))}`}</span>
              <span class="hdr-title">${{ hoy: `Hola, ${h(nombreCorto(user))}`, rutinas: 'Rutinas', historico: 'Histórico', evolucion: 'Histórico', salud: 'Salud', ajustes: 'Mi cuenta' }[activeTab] || 'Fitness MiniApp'}</span>
            </span>
          </button>
          <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0;">
            ${activeTab === 'ajustes' ? `
              <button type="button" class="hdr-docente-slide" data-action="toggle-vista-docente-slide" role="switch" aria-checked="false" title="Cambiar a vista Docente">
                <span class="hdr-docente-slide-lbl">Docente</span>
                <span class="switch"><i></i></span>
              </button>
            ` : `
              ${user && user.esDocente ? `
                <button type="button" class="docente-pill-switch" data-action="switch-vista-activa" data-vista="docente" title="Cambiar a vista Docente">
                  Docente
                </button>
              ` : ''}
              <button type="button" class="icon-btn" data-action="open-sugerencias-modal" title="Enviar sugerencia" aria-label="Enviar sugerencia">
                ${renderIcon('bulb')}
              </button>
            `}
          </div>
        </header>

        <main class="view-container" style="flex: 1;">
          ${content}
          ${renderJFCopyrightSeal()}
        </main>

        <nav class="bottom-nav">
          <button type="button" class="nav-item ${activeTab === 'hoy' ? 'active' : ''}" data-action="switch-tab" data-tab="hoy">
            <span class="nav-icon">${renderIcon('bolt')}</span><span>Entrenar</span>
          </button>
          <button type="button" class="nav-item ${activeTab === 'rutinas' ? 'active' : ''}" data-action="switch-tab" data-tab="rutinas">
            <span class="nav-icon">${renderIcon('clipboard')}</span><span>Rutinas</span>
          </button>
          <button type="button" class="nav-item ${activeTab === 'historico' || activeTab === 'evolucion' ? 'active' : ''}" data-action="switch-tab" data-tab="historico">
            <span class="nav-icon">${renderIcon('chart')}</span><span>Histórico</span>
          </button>
          <button type="button" class="nav-item ${activeTab === 'salud' ? 'active' : ''}" data-action="switch-tab" data-tab="salud">
            <span class="nav-icon">${renderIcon('activity')}</span><span>Salud</span>
          </button>
          <button type="button" class="nav-item ${activeTab === 'ajustes' ? 'active' : ''}" data-action="switch-tab" data-tab="ajustes">
            <span class="nav-icon">${renderIcon('settings')}</span><span>Cuenta</span>
          </button>
        </nav>
      </div>
    `;
  }

  function renderTraineePCLayout(state, user) {
    let content = '';
    if (activeTab === 'hoy') content = renderAlumnoHoySection(state, user);
    else if (activeTab === 'rutinas') content = renderAlumnoRutinasSection(state);
    else if (activeTab === 'historico' || activeTab === 'evolucion') content = renderAlumnoHistoricoSection(state, user);
    else if (activeTab === 'salud') content = renderAlumnoSaludSection(state);
    else content = renderAlumnoAjustesSection(state, user);

    return `
      <div class="layout-pc-shell">
        <aside class="pc-sidebar">
          <div style="display: flex; flex-direction: column; gap: 18px;">
            ${renderAppBrand('Panel de Entrenamiento')}

            <div style="background: var(--bg-card); padding: 14px; border-radius: var(--radius-md);">
              <span class="form-label" style="font-size: 10px; color: var(--text-dim);">Tu Código Único para el Profesor</span>
              <div style="display: flex; align-items: center; justify-content: space-between; margin-top: 8px;">
                <strong style="font-family: var(--font-mono); font-size: 16px; color: var(--text-main);">${h(state.codigoAlumno)}</strong>
                <button type="button" class="code-pill" data-action="copy-alumno-code" data-code="${h(state.codigoAlumno)}" style="cursor: pointer;">Copiar</button>
              </div>
            </div>

            <nav class="pc-nav-list">
              ${user && user.esDocente ? `
                <button type="button" class="pc-nav-btn docente-pc-switch-btn" data-action="switch-vista-activa" data-vista="docente">
                  ${renderIcon('user')}<span>Cambiar a Docente</span>
                </button>
              ` : ''}
              <button type="button" class="pc-nav-btn ${activeTab === 'hoy' ? 'active' : ''}" data-action="switch-tab" data-tab="hoy">
                ${renderIcon('bolt')}<span>Entrenar</span>
              </button>
              <button type="button" class="pc-nav-btn ${activeTab === 'rutinas' ? 'active' : ''}" data-action="switch-tab" data-tab="rutinas">
                ${renderIcon('clipboard')}<span>Rutinas</span>
              </button>
              <button type="button" class="pc-nav-btn ${activeTab === 'historico' || activeTab === 'evolucion' ? 'active' : ''}" data-action="switch-tab" data-tab="historico">
                ${renderIcon('chart')}<span>Histórico</span>
              </button>
              <button type="button" class="pc-nav-btn ${activeTab === 'salud' ? 'active' : ''}" data-action="switch-tab" data-tab="salud">
                ${renderIcon('activity')}<span>Salud</span>
              </button>
              <button type="button" class="pc-nav-btn ${activeTab === 'ajustes' ? 'active' : ''}" data-action="switch-tab" data-tab="ajustes">
                ${renderIcon('settings')}<span>Mi cuenta</span>
              </button>
              <button type="button" class="pc-nav-btn" data-action="open-sugerencias-modal">
                ${renderIcon('bulb')}<span>Sugerencias</span>
              </button>
            </nav>

            ${renderThemeSelector()}
          </div>

          <div style="padding-top: 12px; font-size: 12px; color: var(--text-dim);">
            <div>Alumno: <strong style="color: var(--text-muted);">${h(user.displayName)}</strong></div>
            <div style="margin-top: 4px;">
              <button type="button" class="btn-logout" data-action="logout">Cerrar Sesión</button>
            </div>
            ${renderJFCopyrightSeal()}
          </div>
        </aside>

        <main class="pc-main-workspace" style="display: flex; flex-direction: column; gap: 20px;">
          ${content}
        </main>
      </div>
    `;
  }

  // ==========================================
  // 9. MODALES: CONSTRUCTOR DE RUTINAS, AMRAP, SUGERENCIAS Y CATÁLOGO TOTAL (+)
  // ==========================================
  let scrollPosBeforeModal = 0;
  function renderModals() {
    let overlay = document.getElementById('modal-overlay');
    if (!activeModal) {
      lastRenderedModalType = null;
      if (overlay) overlay.remove();
      if (document.body.style.position === 'fixed') {
        const top = document.body.style.top;
        document.body.style.position = '';
        document.body.style.top = '';
        document.body.style.width = '';
        document.body.style.overflow = '';
        document.body.classList.remove('modal-open');
        const scrollY = parseInt(top || '0', 10) * -1;
        window.scrollTo(0, scrollY || scrollPosBeforeModal);
      }
      return;
    }

    if (document.body.style.position !== 'fixed') {
      scrollPosBeforeModal = window.pageYOffset || document.documentElement.scrollTop;
      document.body.style.position = 'fixed';
      document.body.style.top = `-${scrollPosBeforeModal}px`;
      document.body.style.width = '100%';
      document.body.style.overflow = 'hidden';
      document.body.classList.add('modal-open');
    }

    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'modal-overlay';
      overlay.className = 'modal-overlay';
      overlay.addEventListener('touchmove', e => {
        if (e.target === overlay) e.preventDefault();
      }, { passive: false });
      document.body.appendChild(overlay);
    }

    const isSameModalOpen = Boolean(overlay.firstElementChild && lastRenderedModalType === activeModal.type);
    lastRenderedModalType = activeModal.type;

    const state = (activeModal.targetUser || activeModal.targetUsername || draftRutina.targetUsername)
      ? Store.getUserState(activeModal.targetUser || activeModal.targetUsername || draftRutina.targetUsername)
      : Store.getState();

    paintModalContent();
    if (isSameModalOpen) {
      const cardEl = overlay.querySelector('.modal-card');
      if (cardEl) cardEl.classList.add('modal-no-anim');
    }
    return;

    function paintModalContent() {

    // MODAL 1: Crear Cuenta Nueva Limpia (Alumno o Profesor)
    if (activeModal.type === 'register') {
      overlay.innerHTML = `
        <div class="modal-card">
          <div class="modal-header-sticky">
            <div>
                            <h2 class="modal-title">Crear cuenta</h2>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>
          <form data-action="submit-register" style="display: flex; flex-direction: column; gap: 12px;">
            <div class="form-group">
              <label class="form-label">Voy a usar la app como</label>
              <select id="reg-role" class="form-input">
                <option value="alumno" selected>Alumno</option>
                <option value="ambos">Alumno y Docente (ambas vistas)</option>
                <option value="profesor">Solo Docente</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">Usuario (sin espacios)</label>
              <input type="text" id="reg-username" class="form-input" placeholder="Ej: martin" required autocapitalize="none">
            </div>
            <div class="form-group">
              <label class="form-label">Nombre</label>
              <input type="text" id="reg-display" class="form-input" placeholder="Ej: Martín Gómez" required>
            </div>
            <div class="form-group">
              <label class="form-label">Contraseña o PIN</label>
              <input type="password" id="reg-pin" class="form-input" placeholder="Mínimo 4 caracteres (recomendado 6+)" minlength="4" required>
            </div>
            <label style="display: flex; align-items: flex-start; gap: 8px; font-size: 12px; color: var(--text-muted); line-height: 1.4; cursor: pointer;">
              <input type="checkbox" id="reg-terms" required style="margin-top: 2px; width: 16px; height: 16px; accent-color: var(--accent);">
              <span>Declaro ser mayor de 18 años (o contar con autorización) y acepto las <button type="button" class="btn-link" data-action="open-legales-modal" style="font-size: 12px; padding: 0;">Bases y Condiciones Beta, Privacidad (datos de salud/fotos locales) y Aviso Médico</button>.</span>
            </label>
            <div style="display: flex; gap: 10px; margin-top: 6px;">
              <button type="button" class="btn-secondary" data-action="close-modal">Cancelar</button>
              <button type="submit" class="btn-primary">Crear cuenta</button>
            </div>
          </form>
        </div>
      `;
      return;
    }

    // MODAL 2: Constructor de Rutina (Nombre, Días de Semana, Horario y Botón + para Catálogo - SIN TIEMPO)
    if (activeModal.type === 'rutina-builder') {
      overlay.innerHTML = `
        <div class="modal-card">
          <div class="card-header">
            <div>
              <h2 class="modal-title">${draftRutina.id ? 'Editar rutina' : 'Nueva rutina'}</h2>
              ${draftRutina.targetUsername ? `<span class="net-status" style="margin: 0;">Para @${h(draftRutina.targetUsername)}</span>` : ''}
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>

          <div class="form-group">
            <label class="form-label">Nombre</label>
            <input type="text" id="builder-rutina-nombre" class="form-input" value="${h(draftRutina.nombre)}" placeholder="Ej: Torso y pierna">
          </div>

          <div style="display: grid; grid-template-columns: 2fr 1fr; gap: 12px;">
            <div class="form-group">
              <label class="form-label">Días</label>
              <div class="day-chips">
                ${DIAS_SEMANA.map(d => `
                  <button type="button" class="day-chip ${draftRutina.dias.includes(d) ? 'selected' : ''}" data-action="toggle-builder-dia" data-dia="${d}">
                    ${d}
                  </button>
                `).join('')}
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">Horario</label>
              <input type="time" id="builder-rutina-horario" class="form-input" value="${h(draftRutina.horario || '19:00')}">
            </div>
          </div>

          <!-- Lista de ejercicios agregados al borrador y botón "+" para abrir el Catálogo -->
          <div style="padding-top: 12px; display: flex; flex-direction: column; gap: 10px;">
            <div style="display: flex; justify-content: space-between; align-items: center;">
              <span class="form-label">Ejercicios (${draftRutina.ejercicios.length})</span>
              <button type="button" class="btn-primary" data-action="open-catalog-from-builder" style="width: auto; min-height: 36px; padding: 0 12px; font-size: 12px !important;">
                ${renderIcon('plus')} Agregar
              </button>
            </div>

            ${draftRutina.ejercicios.length === 0 ? `
              <div style="padding: 18px; text-align: center; background: var(--bg-elevated); border-radius: var(--radius-md); font-size: 12px; color: var(--text-dim);">
                Todavía no agregaste ejercicios.
              </div>
            ` : `
              <div style="display: flex; flex-direction: column; gap: 6px; max-height: 240px; overflow-y: auto;">
                ${draftRutina.ejercicios.map((re, idx) => {
                  const ej = (state.ejercicios || []).find(e => e.id === re.ejercicioId)
                    || Engine.CATALOGO_EJERCICIOS.find(e => e.id === re.ejercicioId)
                    || { nombre: re.nombre || re.ejercicioId };
                  return `
                    <div style="display: flex; justify-content: space-between; align-items: center; background: var(--bg-elevated); padding: 8px 12px; border-radius: var(--radius-sm); font-size: 13px;">
                      <div>
                        <strong style="color: var(--text-main);">${idx + 1}. ${h(ej ? ej.nombre : re.ejercicioId)}</strong>
                        <div style="font-size: 11px; color: var(--text-dim); font-family: var(--font-mono);">
                          ${re.seriesObjetivo} series × ${h(re.repsObjetivo)} reps
                        </div>
                      </div>
                      <button type="button" data-action="remove-draft-ej" data-index="${idx}" style="color: var(--text-dim); font-weight: 900;">✕</button>
                    </div>
                  `;
                }).join('')}
              </div>
            `}
          </div>

          <div style="display: flex; gap: 10px; margin-top: 6px;">
            <button type="button" class="btn-secondary" data-action="close-modal">Cancelar</button>
            <button type="button" class="btn-primary" data-action="save-built-rutina">
              Guardar rutina
            </button>
          </div>
        </div>
      `;
      return;
    }

    // MODAL 3: Catálogo Total de Ejercicios (Activación, Movilidad, Fuerza y AMRAP)
    if (activeModal.type === 'catalog-picker') {
      const ejercicios = Engine.getCatalogoVisible(state.ejercicios || []);
      const normSearch = txt => String(txt || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const busqTrim = normSearch(catalogoBusqueda).trim();
      const grupoPrioritario = activeModal.bloque === 'activacion' || activeModal.bloque === 'movilidad'
        ? activeModal.bloque
        : (catalogoFiltroGrupo !== 'todos' ? catalogoFiltroGrupo : '');
      const filtrados = ejercicios
        .filter(e => {
          const matchGrupo = busqTrim.length > 0 || catalogoFiltroGrupo === 'todos' || e.grupoMuscular === catalogoFiltroGrupo;
          const matchTexto = !busqTrim || normSearch(e.nombre).includes(busqTrim) || normSearch(e.musculoActivo).includes(busqTrim);
          return matchGrupo && matchTexto;
        })
        .sort((a, b) => {
          if (busqTrim.length > 0 && grupoPrioritario) {
            const aPref = a.grupoMuscular === grupoPrioritario ? 0 : 1;
            const bPref = b.grupoMuscular === grupoPrioritario ? 0 : 1;
            if (aPref !== bPref) return aPref - bPref;
          }
          return 0;
        });

      const esEstandarPicker = activeModal.mode === 'estandar-activacion' || activeModal.mode === 'estandar-movilidad';
      const esModoMovilidad = activeModal.mode === 'workout-movilidad' || activeModal.mode === 'estandar-movilidad' || activeModal.bloque === 'movilidad';
      const esModoPesoDocente = activeModal.mode === 'docente-day' && activeModal.bloque !== 'activacion';
      const mostrarPesoPicker = esModoMovilidad || esModoPesoDocente;
      const esModoAmrap = activeModal.mode === 'append-to-amrap';
      const bloqueLabelMap = { activacion: 'Activación', movilidad: 'Movilidad', A: 'Fuerza A', B: 'Fuerza B', cierre: 'Cierre' };
      const destino = esEstandarPicker
        ? (activeModal.mode === 'estandar-activacion' ? 'Activación estándar' : 'Movilidad estándar')
        : (esModoAmrap ? 'tu AMRAP' : (activeModal.bloque && bloqueLabelMap[activeModal.bloque]) || '');
      const nombreGrupo = g => (g === 'todos' ? 'Todos' : g === 'activacion' ? 'Activación' : g === 'amrap' ? 'AMRAP' : g.charAt(0).toUpperCase() + g.slice(1));
      const prevList = overlay.querySelector('.picker-list');
      const prevScroll = prevList ? prevList.scrollTop : 0;
      const prevChips = overlay.querySelector('.chip-scroller');
      const prevChipScroll = prevChips ? prevChips.scrollLeft : 0;

      overlay.innerHTML = `
        <div class="modal-card modal-picker ${isSameModalOpen ? 'modal-no-anim' : ''}" style="max-width: 560px;">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title">Agregar ejercicio</h2>
              ${destino ? `<span class="net-status" style="margin: 0;">Para ${h(destino)}${activeModal.targetUser ? ` · @${h(activeModal.targetUser)}` : ''}</span>` : ''}
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>

          <div class="search-box">
            ${renderIcon('search')}
            <input type="text" id="catalog-search-input" class="form-input" value="${h(catalogoBusqueda)}" placeholder="Buscar ejercicio" data-action="search-catalog" autocomplete="off">
          </div>

          <div class="chip-scroller">
            ${GRUPOS_CATALOGO.map(g => `
              <button type="button" class="chip chip-filter ${catalogoFiltroGrupo === g ? 'active' : ''}" data-action="filter-catalog-modal" data-group="${g}">${nombreGrupo(g)}</button>
            `).join('')}
          </div>
          ${(activeModal.bloque === 'activacion' || activeModal.bloque === 'movilidad') ? `
            <p class="picker-free-hint">Podés buscar y sumar cualquier ejercicio del catálogo aunque figure en otro grupo.</p>
          ` : ''}

          <div class="picker-params" style="grid-template-columns: ${mostrarPesoPicker ? 'repeat(3, 1fr)' : 'repeat(2, 1fr)'};">
            <label><span>Series</span><input type="number" id="picker-series" class="form-input" value="${esModoMovilidad || activeModal.bloque === 'activacion' ? '2' : '3'}" min="1" max="12" inputmode="numeric"></label>
            <label><span>Repeticiones</span><input type="text" id="picker-reps" class="form-input" value="${esModoMovilidad || activeModal.bloque === 'activacion' ? '12' : (esModoAmrap ? '12 reps' : '8-10')}"></label>
            ${mostrarPesoPicker ? `<label><span>Peso (kg)</span><input type="text" id="picker-peso" class="form-input" value="0" inputmode="decimal" autocomplete="off" data-select-on-focus="1"></label>` : ''}
          </div>

          <div class="picker-list">
            ${filtrados.map(e => {
              const media = Engine.resolveEjercicioMedia(e);
              return `
                <div class="catalog-row">
                  <div class="ej-thumb" data-action="view-ejercicio" data-ejercicio-id="${h(e.id)}" style="width: 42px; height: 42px;" title="Ver técnica">
                    ${media.illustrationUrl ? `<img class="ej-thumb-img" src="${h(media.illustrationUrl)}" alt="" loading="lazy">` : `<div class="ej-thumb-fallback">${h((e.nombre || 'EJ').slice(0, 2).toUpperCase())}</div>`}
                  </div>
                  <button type="button" class="check-row-text" data-action="pick-catalog-exercise" data-ejercicio-id="${h(e.id)}" style="text-align: left;">
                    <strong>${h(e.nombre)}</strong>
                    <small style="text-transform: capitalize;">${h(e.grupoMuscular)} · ${h(e.equipo)}${e.esAmrap || e.grupoMuscular === 'amrap' ? ` · ${e.tiempoTrabajoSeg || 40}s/${e.tiempoDescansoSeg || 20}s` : ''}</small>
                  </button>
                  <button type="button" class="btn-secondary btn-sm" data-action="pick-catalog-exercise" data-ejercicio-id="${h(e.id)}">Agregar</button>
                </div>
              `;
            }).join('')}
            <button type="button" class="catalog-row catalog-row-create" data-action="open-create-custom-ejercicio" data-bloque="${h(activeModal.bloque || '')}" data-grupo="${h(catalogoFiltroGrupo !== 'todos' ? catalogoFiltroGrupo : '')}" data-from-picker="true">
              <span class="list-row-icon">${renderIcon('plus')}</span>
              <span class="check-row-text"><strong>${filtrados.length === 0 ? 'No figura: crear ejercicio' : '¿No figura? Crear ejercicio'}</strong><small>Queda guardado en tu catálogo</small></span>
            </button>
          </div>
        </div>
      `;
      const newList = overlay.querySelector('.picker-list');
      if (newList) {
        newList.scrollTop = resetPickerScroll ? 0 : prevScroll;
        resetPickerScroll = false;
      }
      const newChips = overlay.querySelector('.chip-scroller');
      if (newChips) {
        newChips.scrollLeft = prevChipScroll;
      }
      return;
    }

    // MODAL 4: Crear un Ejercicio Personalizado Nuevo en el Catálogo (simple: patrón queda pendiente para curación)
    if (activeModal.type === 'create-custom-ejercicio') {
      const defGrupo = activeModal.defaultGrupo || (activeModal.targetBloque === 'activacion' ? 'activacion' : (activeModal.targetBloque === 'movilidad' ? 'movilidad' : (activeModal.targetBloque === 'cierre' ? 'brazos' : 'pecho')));
      const esActOMov = defGrupo === 'activacion' || defGrupo === 'movilidad';
      const tieneDestino = Boolean(activeModal.targetBloque || activeModal.returnContext);
      const opcionesGrupo = [
        ['activacion', 'Activación'],
        ['movilidad', 'Movilidad'],
        ['pecho', 'Pecho'],
        ['espalda', 'Espalda'],
        ['piernas', 'Piernas'],
        ['hombros', 'Hombros'],
        ['brazos', 'Brazos'],
        ['core', 'Core'],
        ['amrap', 'AMRAP']
      ];
      overlay.innerHTML = `
        <div class="modal-card">
          <div class="card-header">
            <div>
              ${activeModal.targetBloque ? `<span class="net-status" style="margin: 0 0 2px;">Se suma a ${h({ activacion: 'Activación', movilidad: 'Movilidad', A: 'Fuerza A', B: 'Fuerza B', cierre: 'Cierre' }[activeModal.targetBloque] || activeModal.targetBloque)}</span>` : ''}
              <h2 class="modal-title">Crear ejercicio</h2>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>
          <form data-action="submit-custom-ejercicio" style="display: flex; flex-direction: column; gap: 10px;">
            <div class="form-group">
              <label class="form-label" for="custom-ej-nombre">Nombre</label>
              <input type="text" id="custom-ej-nombre" class="form-input" placeholder="Ej: Remo renegado o Pallof con banda" required>
              <div id="custom-ej-similares" class="similares-box" style="display: none;"></div>
            </div>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
              <div class="form-group">
                <label class="form-label" for="custom-ej-grupo">Grupo</label>
                <select id="custom-ej-grupo" class="form-input">
                  ${opcionesGrupo.map(([v, lbl]) => `<option value="${v}" ${defGrupo === v ? 'selected' : ''}>${lbl}</option>`).join('')}
                </select>
              </div>
              <div class="form-group">
                <label class="form-label" for="custom-ej-equipo">Equipo</label>
                <select id="custom-ej-equipo" class="form-input">
                  <option value="barra">Barra</option>
                  <option value="mancuerna">Mancuerna</option>
                  <option value="kettlebell">Pesa rusa</option>
                  <option value="polea">Polea</option>
                  <option value="maquina">Máquina</option>
                  <option value="corporal">Corporal</option>
                  <option value="banda">Banda</option>
                  <option value="disco">Disco / Otros</option>
                </select>
              </div>
            </div>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
              <div class="form-group">
                <label class="form-label" for="custom-ej-series">Series</label>
                <input type="text" id="custom-ej-series" class="form-input" value="${esActOMov ? '2' : '3'}" inputmode="numeric" autocomplete="off" data-select-on-focus="1">
              </div>
              <div class="form-group">
                <label class="form-label" for="custom-ej-reps">Repeticiones</label>
                <input type="text" id="custom-ej-reps" class="form-input" value="${esActOMov ? '12' : '8-12'}" autocomplete="off" data-select-on-focus="1" placeholder="Ej: 12 o 10-12">
              </div>
            </div>
            <div class="form-group">
              <label class="form-label" for="custom-ej-musculo">Músculo principal (opcional)</label>
              <input type="text" id="custom-ej-musculo" class="form-input" placeholder="Opcional (ej. Espalda / Glúteos)">
            </div>
            <div class="form-group">
              <label class="form-label" for="custom-ej-notas">Notas técnicas (opcional)</label>
              <input type="text" id="custom-ej-notas" class="form-input" placeholder="Indicaciones de postura o recorrido">
            </div>
            <p style="margin: 0; font-size: 11px; color: var(--text-dim);">Se guarda al instante en tu dispositivo. Los datos técnicos (patrón e imagen) quedan pendientes hasta revisarlos en nuestra base.</p>
            <button type="submit" class="btn-primary">${tieneDestino ? 'Guardar y sumar' : 'Guardar'}</button>
          </form>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'edit-act-mov') {
      const esMov = activeModal.tipo === 'movilidad';
      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 440px;">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title" style="font-size: 17px;">${h(activeModal.nombre || (esMov ? 'Editar movilidad' : 'Editar activación'))}</h2>
              <span class="net-status" style="margin: 2px 0 0;">${esMov ? 'Movilidad' : 'Activación'} · Ajustá series y repeticiones</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>
          <form data-action="submit-edit-act-mov" style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: grid; grid-template-columns: ${esMov ? '1fr 1fr 1fr' : '1fr 1fr'}; gap: 8px;">
              <div class="form-group">
                <label class="form-label" for="edit-am-series">Series</label>
                <input type="text" id="edit-am-series" class="form-input" value="${h(activeModal.series || '2')}" inputmode="numeric" autocomplete="off" data-select-on-focus="1">
              </div>
              <div class="form-group">
                <label class="form-label" for="edit-am-reps">Repes</label>
                <input type="text" id="edit-am-reps" class="form-input" value="${h(activeModal.reps || '12')}" autocomplete="off" data-select-on-focus="1" placeholder="Ej: 15">
              </div>
              ${esMov ? `
                <div class="form-group">
                  <label class="form-label" for="edit-am-peso">Peso (kg)</label>
                  <input type="text" id="edit-am-peso" class="form-input" value="${h(activeModal.pesoKg != null ? String(activeModal.pesoKg) : '0')}" inputmode="decimal" autocomplete="off" data-select-on-focus="1">
                </div>
              ` : ''}
            </div>
            <div class="form-group">
              <label class="form-label" for="edit-am-notas">Nota (opcional)</label>
              <input type="text" id="edit-am-notas" class="form-input" value="${h(activeModal.notas || '')}" placeholder="Ej: Pausa de 2 seg arriba">
            </div>
            <div class="modal-actions">
              <button type="button" class="btn-secondary" data-action="close-modal">Cancelar</button>
              <button type="submit" class="btn-primary">Guardar cambios</button>
            </div>
          </form>
        </div>
      `;
      return;
    }

    // MODAL 5: Visor de Posición Inicial y Final (exactamente 2 imágenes locales, sin GIFs)
    if (activeModal.type === 'view-ejercicio') {
      const legacyIdMap = {
        'ej-act-cat-camel': 'ej-act-gato-camello',
        'ej-press-banca-plano': 'ej-press-banca',
        'ej-amrap-kettlebell-swing': 'ej-amrap-kb-swing'
      };
      const lookupId = legacyIdMap[activeModal.ejercicioId] || activeModal.ejercicioId;
      const ejCatalog = Engine.CATALOGO_EJERCICIOS.find(e => e.id === lookupId);
      const ejState = (state.ejercicios || []).find(e => e.id === lookupId || e.id === activeModal.ejercicioId);
      const ej = ejState
        ? { ...ejCatalog, ...ejState }
        : (ejCatalog || { id: lookupId, nombre: 'Ejercicio', grupoMuscular: 'pecho', equipo: 'barra', notas: '' });

      const media = Engine.resolveEjercicioMedia(ej);

      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 560px;">
          <div class="modal-header-sticky">
            <div style="min-width: 0;">
              <h2 class="modal-title" style="font-size: 18px;">${h(ej.nombre)}</h2>
              <span class="net-status" style="margin: 2px 0 0; text-transform: capitalize;">${h(ej.grupoMuscular)} · ${h(ej.equipo)}</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>

          <div class="frames-compare">
            <div class="frame-card">
              <span class="frame-badge">1 · Inicio</span>
              <img src="${h(media.startImgUrl)}" alt="${h(ej.nombre)} posición inicial" class="frame-img" data-fallback-sibling="true" />
              <div class="illustration-fallback" style="display: none;">${renderIcon('dumbbell')}<span>Sin imagen inicial</span></div>
            </div>
            <div class="frame-card">
              <span class="frame-badge frame-badge-accent">2 · Final</span>
              <img src="${h(media.endImgUrl)}" alt="${h(ej.nombre)} posición final" class="frame-img" data-fallback-sibling="true" />
              <div class="illustration-fallback" style="display: none;">${renderIcon('dumbbell')}<span>Sin imagen final</span></div>
            </div>
          </div>

          <div class="tech-notes">
            ${ej.musculoActivo ? `<p><strong>Trabaja:</strong> ${h(ej.musculoActivo)}</p>` : ''}
            ${ej.prescripcionSugerida ? `<p><strong>Dosificación sugerida:</strong> ${h(ej.prescripcionSugerida)}</p>` : ''}
            <p><strong>Técnica:</strong> ${h(ej.notas || 'Recorrido completo, bajada controlada y abdomen firme.')}</p>
          </div>

          <button type="button" class="btn-link report-img-btn" data-action="report-wrong-exercise-img" data-ejercicio-id="${h(ej.id)}">
            ${activeModal.imgReported ? '✓ Imagen reportada para revisión' : 'Avisar si la imagen no corresponde'}
          </button>

          <button type="button" class="btn-secondary" data-action="close-modal">Listo</button>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'legales') {
      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 540px;">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title" style="font-size: 17px;">Bases, Privacidad y Aviso Médico</h2>
              <span class="net-status" style="margin: 2px 0 0;">Versión Legal 1.1 (Beta Piloto) · © JF Development</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal">${renderIcon('x')}</button>
          </div>
          <div class="legal-doc">
            <div class="legal-section">
              <h4>1. Versión Beta / Prueba con Usuarios Invitados y Respaldo Local</h4>
              <p>Estás utilizando una <strong>versión de prueba piloto (Beta v${APP_VERSION})</strong> pensada para evaluar usabilidad junto a amigos, alumnos y entrenadores. Durante esta etapa pueden aplicarse mejoras visuales o de estructura.</p>
              <p>Como la app funciona 100% <em>Offline-First</em> en la memoria de tu navegador, <strong>borrar la caché/datos de Safari o Chrome o desinstalar la PWA elimina los registros locales</strong> si no descargaste antes un archivo de respaldo desde <strong>Cuenta → Guardar respaldo</strong>.</p>
            </div>
            <div class="legal-section">
              <h4>2. Aviso Médico, Edad Mínima (+18) y Deslinde Deportivo</h4>
              <p><strong>Mi Gimnasio (Fitness MiniApp)</strong> es una herramienta de registro deportivo. Sus rutinas base, láminas, estimaciones de 1RM e índices de recuperación (Readiness) tienen fines informativos y <strong>no reemplazan el diagnóstico ni la supervisión de un médico deportólogo, kinesiólogo o profesor matriculado</strong>.</p>
              <p>Al registrarte declarás ser mayor de 18 años (o contar con autorización de padre/tutor) y poseer apto físico vigente. Interrumpí el ejercicio de inmediato ante dolor agudo, mareos o falta de aire.</p>
            </div>
            <div class="legal-section">
              <h4>3. Privacidad y Datos Sensibles (Ley N° 25.326 · Arts. 2, 6, 7 y 14)</h4>
              <p>De conformidad con la <strong>Ley N° 25.326 de Protección de los Datos Personales (República Argentina)</strong>, tus datos físicos (peso, sueño, lesiones, marcas) y tus <strong>fotos de perfil, fondo o progreso permanecen exclusivamente en tu dispositivo</strong> bajo clave aislada y nunca se envían a servidores externos.</p>
              <p>La bóveda opcional en la nube (Supabase Vault) usa una clave privada generada en tu dispositivo para resguardar rutinas y series; solo vos decidís con quién compartir tu código de vinculación. Si enviás capturas voluntariamente en el <strong>Buzón de Sugerencias</strong>, se usan únicamente para corregir errores reportados y se eliminan tras resolverlos. No vendemos ni cedemos datos ni usamos cookies de rastreo publicitario.</p>
            </div>
            <div class="legal-section">
              <h4>4. Derechos ARCO, Órgano de Control (AAIP) y Contacto</h4>
              <p>El titular de los datos tiene derecho de acceso, rectificación, actualización y supresión (Ley 25.326). Contacto directo del responsable: <strong>privacidad@jfdevelopment.app</strong> · Jurisdicción: República Argentina.</p>
              <p style="font-size: 11px;">La <em>Agencia de Acceso a la Información Pública (AAIP)</em>, en su carácter de Órgano de Control de la Ley N° 25.326, tiene la atribución de atender las denuncias y reclamos que interpongan quienes resulten afectados en sus derechos por incumplimiento de las normas vigentes en materia de protección de datos personales.</p>
              ${Store.user ? `
                <button type="button" class="btn-secondary" data-action="reset-account-zero" style="width: 100%; margin-top: 6px; color: var(--danger); border-color: rgba(239,68,68,0.35);">
                  Reiniciar mi cuenta a cero (borrar entrenamientos y rutinas)
                </button>
              ` : ''}
            </div>
          </div>
          <button type="button" class="btn-primary" data-action="close-modal">Entendido</button>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'change-pin') {
      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 420px;">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title" style="font-size: 17px;">Cambiar contraseña / PIN</h2>
              <span class="net-status" style="margin: 2px 0 0;">Cifrado local SHA-256 con sal por usuario</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal">${renderIcon('x')}</button>
          </div>
          <form data-action="submit-change-pin" style="display: flex; flex-direction: column; gap: 12px;">
            <div class="form-group">
              <label class="form-label" for="pin-actual">Contraseña o PIN actual</label>
              <input type="password" id="pin-actual" class="form-input" placeholder="Tu contraseña actual" required autocomplete="current-password">
            </div>
            <div class="form-group">
              <label class="form-label" for="pin-nuevo">Nueva contraseña o PIN</label>
              <input type="password" id="pin-nuevo" class="form-input" placeholder="Mínimo 4 caracteres (recomendado 6+)" minlength="4" required autocomplete="new-password">
            </div>
            <div class="form-group">
              <label class="form-label" for="pin-confirm">Repetir nueva contraseña</label>
              <input type="password" id="pin-confirm" class="form-input" placeholder="Repetí la nueva contraseña" minlength="4" required autocomplete="new-password">
            </div>
            <div class="modal-actions">
              <button type="button" class="btn-secondary" data-action="close-modal">Cancelar</button>
              <button type="submit" class="btn-primary">Guardar contraseña</button>
            </div>
          </form>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'admin-ejercicios') {
      overlay.innerHTML = `
        <div class="modal-card modal-picker" style="max-width: 540px;">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title" style="font-size: 17px;">Ejercicios propuestos (Admin)</h2>
              <span class="net-status" style="margin: 2px 0 0;">Base global de curación · ${adminEjPropuestos.length} enviados</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal">${renderIcon('x')}</button>
          </div>
          <div class="picker-list" style="gap: 8px;">
            ${!adminEjPropuestosLoaded ? `<p class="empty-hint">Cargando propuestos desde Supabase...</p>` : (
              adminEjPropuestos.length === 0 ? `<p class="empty-hint">No hay ejercicios propuestos pendientes.</p>` : adminEjPropuestos.map(p => `
                <div class="card card-flat" style="padding: 10px 12px; gap: 6px;">
                  <div class="row-between">
                    <strong>${h(p.nombre)}</strong>
                    <span class="badge">${h(p.estado || 'pendiente')}</span>
                  </div>
                  <small style="color: var(--text-muted); text-transform: capitalize;">
                    ${h(p.grupoMuscular || '')} · ${h(p.equipo || '')}${p.musculoActivo ? ` · ${h(p.musculoActivo)}` : ''}${p.patronMovimiento ? ` · ${h(p.patronMovimiento)}` : ''}
                  </small>
                  ${p.coincidenciasCatalogo && p.coincidenciasCatalogo.length ? `
                    <small style="color: var(--accent-amber);">Similares en catálogo: ${p.coincidenciasCatalogo.map(h).join(', ')}</small>
                  ` : ''}
                  <small style="color: var(--text-dim);">Enviado por ${h(p.autor || 'Usuario')} · ${h(p.fecha || '')}</small>
                  <div style="display: flex; gap: 6px; flex-wrap: wrap; margin-top: 2px;">
                    <button type="button" class="chip chip-filter ${p.estado === 'necesita_imagen' ? 'active' : ''}" data-action="admin-set-ej-prop-estado" data-id="${h(p.id)}" data-estado="necesita_imagen">Falta imagen</button>
                    <button type="button" class="chip chip-filter ${p.estado === 'agregado' ? 'active' : ''}" data-action="admin-set-ej-prop-estado" data-id="${h(p.id)}" data-estado="agregado">Agregado</button>
                    <button type="button" class="chip chip-filter" data-action="admin-set-ej-prop-estado" data-id="${h(p.id)}" data-estado="descartado" style="color: var(--accent-rose);">Descartar</button>
                  </div>
                </div>
              `).join('')
            )}
          </div>
          <button type="button" class="btn-secondary" data-action="close-modal">Cerrar</button>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'view-local-photo') {
      const foto = (state.fotos || []).find(f => f.id === activeModal.fotoId && !f.deleted);
      if (!foto) {
        activeModal = null;
        overlay.remove();
        lastRenderedModalType = null;
        return;
      }
      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 480px;">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title" style="font-size: 17px;">Foto privada · ${h(formatFechaDMY(foto.fecha))}</h2>
              <span class="net-status" style="margin: 2px 0 0;">${foto.origen === 'checkin' ? 'Check-in gimnasio' : 'Registro de Salud'}${foto.hora ? ` · ${h(foto.hora)}` : ''}</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal">${renderIcon('x')}</button>
          </div>
          <div style="border-radius: 14px; overflow: hidden; background: #0B0B0D;">
            <img src="${foto.dataUrl}" alt="Foto privada del ${h(formatFechaDMY(foto.fecha))}" style="display: block; width: 100%; height: auto; max-height: 60vh; object-fit: contain;" />
          </div>
          <p class="local-privacy-note" style="margin: 0;">
            ${renderIcon('lock')}
            <span><strong>Privada y 100% local:</strong> guardada únicamente en la memoria de este teléfono. No se comparte ni se envía a ningún lado.</span>
          </p>
          <div class="modal-actions">
            <button type="button" class="btn-secondary" data-action="delete-local-photo" data-foto-id="${h(foto.id)}" style="color: var(--accent-rose);">
              ${renderIcon('trash')} Borrar
            </button>
            <button type="button" class="btn-primary" data-action="close-modal">Cerrar</button>
          </div>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'detalle-clase') {
      const det = Engine.computeDetalleClase(state, activeModal.entrenamientoId);
      if (!det) {
        activeModal = null;
        overlay.remove();
        lastRenderedModalType = null;
        return;
      }
      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 500px;">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title" style="font-size: 17px;">${h(det.nombre)}</h2>
              <span class="net-status" style="margin: 2px 0 0;">${h(formatFechaDMY(det.fecha))}${det.inicio ? ` · ${h(det.inicio)} hs` : ''}${det.duracionMin != null ? ` · ${det.duracionMin} min` : ''}</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal">${renderIcon('x')}</button>
          </div>

          <div class="kpi-row">
            <div class="kpi"><strong>${det.volumen.toLocaleString('es-AR')}</strong><span>kg movidos</span></div>
            <div class="kpi"><strong>${det.totalSeries}</strong><span>series</span></div>
            <div class="kpi"><strong>${det.ejercicios.length}</strong><span>ejercicios</span></div>
          </div>

          <div class="detalle-series-list">
            ${det.ejercicios.map(item => `
              <div class="card card-flat" style="padding: 10px 12px !important; gap: 6px !important;">
                <div class="row-between">
                  <button type="button" class="rutina-ej-name" data-action="view-ejercicio" data-ejercicio-id="${h(item.ej.id)}" style="font-weight: 700;">${h(item.ej.nombre)}</button>
                  <span class="section-meta">${item.volumenEj.toLocaleString('es-AR')} kg</span>
                </div>
                <div class="detalle-chips-wrap">
                  ${item.series.map(sr => `
                    <span class="badge" style="font-family: var(--font-mono); font-size: 11px;">#${sr.numeroSerie}: ${sr.pesoKg} kg${sr.multiplicadorCarga === 2 ? ' ×2' : ''} × ${sr.reps}${sr.rpe ? ` · RPE ${sr.rpe}` : ''}</span>
                  `).join('')}
                </div>
              </div>
            `).join('')}
          </div>

          <button type="button" class="btn-primary" data-action="close-modal">Cerrar</button>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'link-alumno-modal') {
      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 440px;">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title" style="font-size: 18px;">Vincular alumno</h2>
              <span class="net-status" style="margin: 2px 0 0;">Ingresá el código único de tu alumno</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>
          <form data-action="docente-submit-link" style="display: flex; flex-direction: column; gap: 10px;">
            <div class="form-group">
              <label class="form-label" for="link-alumno-code">Código de alumno</label>
              <input type="text" id="link-alumno-code" class="form-input" placeholder="Ej: GYM-1024" required style="font-family: var(--font-mono); font-weight: 800; text-transform: uppercase;">
            </div>
            <div class="form-group">
              <label class="form-label" for="link-alumno-name">Nombre (opcional)</label>
              <input type="text" id="link-alumno-name" class="form-input" placeholder="Se completa automático si ya sincronizó">
            </div>
            <div class="modal-actions">
              <button type="button" class="btn-secondary" data-action="close-modal">Cancelar</button>
              <button type="submit" class="btn-primary">Vincular y traer datos</button>
            </div>
          </form>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'docente-edit-ej-dia') {
      const bloqueOpts = [
        ['activacion', 'Activación'],
        ['movilidad', 'Movilidad'],
        ['A', 'Fuerza A'],
        ['B', 'Fuerza B'],
        ['cierre', 'Cierre']
      ];
      const stTarget = activeModal.targetUser ? Store.getUserState(activeModal.targetUser) : null;
      const histEj = stTarget && activeModal.ejercicioId
        ? Engine.computeResumenEjercicioHistorico(stTarget, activeModal.ejercicioId)
        : null;
      const sugEj = stTarget && activeModal.ejercicioId
        ? Engine.sugerirProgresion(stTarget, activeModal.ejercicioId, {
            seriesObjetivo: Number(activeModal.series) || 3,
            repsObjetivo: activeModal.reps || '8-10'
          })
        : null;
      const fmtDM = iso => (iso && iso.length >= 10 ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '');
      const recientes = histEj && Array.isArray(histEj.sesiones) ? histEj.sesiones.slice(0, 3) : [];
      const rpeEditVal = activeModal.rpe != null && activeModal.rpe !== '' ? String(activeModal.rpe) : '';

      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 470px; gap: 10px;">
          <div class="modal-header-sticky">
            <div style="min-width: 0;">
              <h2 class="modal-title" style="font-size: 17px;">${h(activeModal.nombre || 'Editar ejercicio')}</h2>
              <span class="net-status" style="margin: 2px 0 0;">Para @${h(activeModal.targetUser || '')} · hoy</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>

          <div class="docente-calc-box">
            <div class="row-between">
              <strong style="font-size: 12px;">Historial reciente (${histEj ? histEj.totalClases : 0} cl.)</strong>
              ${histEj ? `
                <button type="button" class="btn-link" data-action="open-detalle-ej-historico" data-ejercicio-id="${h(activeModal.ejercicioId)}" style="font-size: 12px; padding: 0;">Ver historial completo</button>
              ` : ''}
            </div>
            ${recientes.length === 0 ? `
              <small style="font-size: 11.5px; color: var(--text-dim);">Sin registros previos de este ejercicio para este alumno.</small>
            ` : `
              ${histEj && histEj.esMancuernaBilateral ? `<small style="font-size: 11px; color: var(--accent-text);">Peso por mancuerna (el volumen se calcula ×2)</small>` : ''}
              <div class="docente-calc-list">
                ${recientes.map(ses => `
                  <div class="docente-calc-row">
                    <span class="docente-calc-fecha">${h(fmtDM(ses.fecha))}</span>
                    <span class="docente-calc-sets">${(ses.series || []).map(sr => `${sr.pesoKg}×${sr.reps}`).join(' · ')}</span>
                    ${ses.rpePromedio != null ? `<span class="perf-rpe-pill ${ses.rpePromedio <= 6.5 ? 'suave' : (ses.rpePromedio <= 8.5 ? 'optimo' : 'limite')}">RPE ${ses.rpePromedio}</span>` : ''}
                  </div>
                `).join('')}
              </div>
            `}
            ${sugEj && sugEj.pesoKg != null ? `
              <div class="docente-sug-bar">
                <div style="min-width: 0;">
                  <strong>Sugerido: ${sugEj.pesoKg} kg × ${sugEj.reps}</strong>
                  <small>${h(sugEj.motivo)}</small>
                </div>
                <button type="button" class="btn-secondary btn-sm"
                  data-action="docente-aplicar-sugerencia"
                  data-peso="${h(String(sugEj.pesoKg))}"
                  data-reps="${h(String(sugEj.reps))}">Aplicar</button>
              </div>
            ` : ''}
          </div>

          <form data-action="docente-submit-edit-ej-dia" style="display: flex; flex-direction: column; gap: 10px;">
            <div class="form-group">
              <label class="form-label" for="doc-edit-bloque">Módulo</label>
              <select id="doc-edit-bloque" class="form-input">
                ${bloqueOpts.map(([val, lbl]) => `<option value="${val}" ${activeModal.bloque === val ? 'selected' : ''}>${lbl}</option>`).join('')}
              </select>
            </div>
            <div class="docente-edit-grid">
              <div class="form-group">
                <label class="form-label" for="doc-edit-series">Series</label>
                <input type="text" id="doc-edit-series" class="form-input" value="${h(String(activeModal.series || 3))}" inputmode="numeric" required data-select-on-focus="1">
              </div>
              <div class="form-group">
                <label class="form-label" for="doc-edit-reps">Repes</label>
                <input type="text" id="doc-edit-reps" class="form-input" value="${h(String(activeModal.reps || '8-10'))}" required data-select-on-focus="1">
              </div>
              <div class="form-group">
                <label class="form-label" for="doc-edit-peso">Peso (kg)</label>
                <input type="text" id="doc-edit-peso" class="form-input" value="${h(String(activeModal.peso || 0))}" inputmode="decimal" data-select-on-focus="1">
              </div>
              <div class="form-group">
                <label class="form-label" for="doc-edit-rpe">RPE obj.</label>
                <select id="doc-edit-rpe" class="form-input">
                  ${[['', '—'], ['6', '6'], ['6.5', '6.5'], ['7', '7'], ['7.5', '7.5'], ['8', '8'], ['8.5', '8.5'], ['9', '9'], ['9.5', '9.5'], ['10', '10']].map(([val, lbl]) => `<option value="${val}" ${rpeEditVal === val ? 'selected' : ''}>${lbl}</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="form-group">
              <label class="form-label" for="doc-edit-notas">Indicación / Nota técnica</label>
              <input type="text" id="doc-edit-notas" class="form-input" value="${h(activeModal.notas || '')}" placeholder="Ej: Pausa abajo 2s o cuidar hombro">
            </div>
            <div class="modal-actions">
              <button type="button" class="btn-secondary" data-action="close-modal">Cancelar</button>
              <button type="submit" class="btn-primary">Guardar y enviar</button>
            </div>
          </form>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'detalle-ej-sesion') {
      const det = Engine.computeDetalleEjercicioFecha(state, activeModal.ejercicioId, activeModal.fecha);
      if (!det) {
        activeModal = null;
        overlay.remove();
        lastRenderedModalType = null;
        return;
      }
      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 480px;">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title" style="font-size: 17px;">${h(det.ej.nombre)}</h2>
              <span class="net-status" style="margin: 2px 0 0;">${h(formatFechaDMY(det.fecha))} · ${det.totalSeries} ${det.totalSeries === 1 ? 'serie' : 'series'}</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal">${renderIcon('x')}</button>
          </div>

          <div class="kpi-row">
            <div class="kpi"><strong>${det.mejorPeso} kg</strong><span>mejor × ${det.mejorReps}</span></div>
            <div class="kpi"><strong>${det.est1RM} kg</strong><span>1RM est.</span></div>
            <div class="kpi"><strong>${det.volumen.toLocaleString('es-AR')}</strong><span>kg totales</span></div>
          </div>

          ${det.series.length === 0 ? `<p class="empty-hint">No se encontraron series en esta fecha.</p>` : `
            <div class="detalle-series-list">
              ${det.series.map(sr => `
                <div class="detalle-serie-row">
                  <span>Serie ${sr.numeroSerie}</span>
                  <strong>${sr.pesoKg} kg${sr.multiplicadorCarga === 2 ? ' (c/u ×2)' : ''} × ${sr.reps} reps${sr.rpe ? ` · RPE ${sr.rpe}` : ''}</strong>
                </div>
              `).join('')}
            </div>
          `}

          <div class="modal-actions">
            <button type="button" class="btn-secondary" data-action="view-ejercicio" data-ejercicio-id="${h(det.ej.id)}">Ver técnica</button>
            <button type="button" class="btn-primary" data-action="close-modal">Cerrar</button>
          </div>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'detalle-ej-historico') {
      const det = Engine.computeResumenEjercicioHistorico(state, activeModal.ejercicioId);
      if (!det) {
        activeModal = null;
        overlay.remove();
        lastRenderedModalType = null;
        return;
      }
      const chartMax = det.serieGrafico.length
        ? Math.max(1, ...det.serieGrafico.map(pt => Number(pt.mejorPeso) || 0))
        : 1;
      const progVal = det.totalClases >= 2
        ? `${det.deltaPesoKg > 0 ? '+' : ''}${det.deltaPesoKg} kg`
        : `${det.ultimoPeso} kg`;
      const progSub = det.totalClases >= 2
        ? (det.deltaPesoPct != null ? `${det.deltaPesoPct > 0 ? '+' : ''}${det.deltaPesoPct}% peso` : 'vs 1ª clase')
        : '1ª sesión';
      const tipoLabel = t => (t === 'dropset' ? 'Drop' : t === 'fallo' ? 'Fallo' : '');

      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 520px; gap: 12px;">
          <div class="modal-header-sticky">
            <div class="det-ej-hdr">
              <div class="ej-thumb" data-action="view-ejercicio" data-ejercicio-id="${h(det.ej.id)}" style="width: 44px; height: 44px; flex-shrink: 0;" title="Ver técnica">
                ${det.media && det.media.illustrationUrl ? `<img class="ej-thumb-img" src="${h(det.media.illustrationUrl)}" alt="" loading="lazy">` : `<div class="ej-thumb-fallback">${h((det.ej.nombre || 'EJ').slice(0, 2).toUpperCase())}</div>`}
              </div>
              <div style="min-width: 0;">
                <h2 class="modal-title" style="font-size: 16.5px;">${h(det.ej.nombre)}</h2>
                <span class="net-status" style="margin: 2px 0 0; text-transform: capitalize;">${h(det.ej.grupoMuscular || 'General')}${det.ej.equipo ? ` · ${h(det.ej.equipo)}` : ''} · Última ${h(formatFechaDMY(det.ultimaFecha))}</span>
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 4px; flex-shrink: 0;">
              <button type="button" class="btn-eye-icon" data-action="view-ejercicio" data-ejercicio-id="${h(det.ej.id)}" title="Ver técnica">${renderIcon('eye')}</button>
              <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
            </div>
          </div>

          <div class="det-ej-kpi-grid">
            <div class="kpi"><strong>${det.mejorPeso} kg</strong><span>× ${det.mejorReps} mejor</span></div>
            <div class="kpi"><strong>${det.mejor1RM} kg</strong><span>1RM est.</span></div>
            <div class="kpi"><strong>${h(progVal)}</strong><span>${h(progSub)}</span></div>
            <div class="kpi"><strong>${det.volumenAcumulado.toLocaleString('es-AR')}</strong><span>kg movidos</span></div>
            <div class="kpi"><strong>${det.totalClases} ${det.totalClases === 1 ? 'cl.' : 'cl.'}</strong><span>${det.totalSeries} ser. · ${det.totalReps} rep.</span></div>
            <div class="kpi"><strong>${det.rpePromedio != null ? `RPE ${det.rpePromedio}` : `${det.ultimoPeso} kg`}</strong><span>${det.rpePromedio != null ? 'promedio' : `últ. × ${det.ultimasReps}`}</span></div>
          </div>

          ${det.esMancuernaBilateral ? `<p class="picker-free-hint" style="margin: 0;">Peso anotado por mancuerna · volumen calculado ×2.</p>` : ''}

          ${det.serieGrafico.length > 0 ? `
            <div class="det-ej-chart-box">
              <div class="row-between">
                <strong style="font-size: 12.5px;">Evolución de carga (${det.serieGrafico.length} sesiones)</strong>
                <small style="font-size: 11px; color: var(--text-dim);">Tocá una barra para ver fecha</small>
              </div>
              <div class="vol-bar-chart vol-bar-chart-mini">
                ${det.serieGrafico.map(pt => {
                  const pKg = Number(pt.mejorPeso) || 0;
                  const pct = Math.max(14, Math.round((pKg / chartMax) * 100));
                  const fP = String(pt.fecha || '').split('-');
                  const ddmm = fP.length === 3 ? `${fP[2]}/${fP[1]}` : '';
                  return `
                    <button type="button" class="vol-bar-col" data-action="open-detalle-ej-sesion" data-ejercicio-id="${h(det.ej.id)}" data-fecha="${h(pt.fecha)}" title="${h(formatFechaDMY(pt.fecha))}: ${pKg} kg">
                      <span class="vol-bar-val">${pKg}</span>
                      <span class="vol-bar-track-v"><i class="vol-bar-fill-v" style="height: ${pct}%;"></i></span>
                      <span class="vol-bar-lbl">${h(ddmm)}</span>
                    </button>
                  `;
                }).join('')}
              </div>
            </div>
          ` : ''}

          <div class="det-ej-sesiones-list">
            <strong style="font-size: 13px;">Todas las sesiones (${det.sesiones.length})</strong>
            ${det.sesiones.map(ses => `
              <div class="det-ej-sesion-card">
                <div class="row-between" style="gap: 8px;">
                  <div style="min-width: 0;">
                    <div class="det-ej-ses-top">
                      <strong>${h(formatFechaDMY(ses.fecha))}</strong>
                      ${ses.esPRPeso ? `<span class="badge badge-neon" style="font-size: 10px;">PR Peso</span>` : (ses.esPR1RM ? `<span class="badge" style="font-size: 10px;">PR 1RM</span>` : '')}
                    </div>
                    <small class="det-ej-ses-meta">${h(ses.nombreClase)} · ${ses.volumen.toLocaleString('es-AR')} kg · 1RM ${ses.est1RM} kg${ses.rpePromedio != null ? ` · RPE ${ses.rpePromedio}` : ''}</small>
                  </div>
                  ${ses.entrenamientoId && ses.entrenamientoId !== 'sin-id' ? `
                    <button type="button" class="btn-link" data-action="open-detalle-clase" data-entrenamiento-id="${h(ses.entrenamientoId)}" style="flex-shrink: 0; font-size: 12px;">Ver clase</button>
                  ` : ''}
                </div>
                <div class="det-ej-series-rows">
                  ${ses.series.map(sr => `
                    <div class="det-ej-serie-item">
                      <span>S${sr.numeroSerie}${tipoLabel(sr.tipo) ? ` · ${tipoLabel(sr.tipo)}` : ''}</span>
                      <strong>${sr.pesoKg} kg${sr.multiplicadorCarga === 2 ? ' c/u' : ''} × ${sr.reps}${sr.rpe != null ? ` · RPE ${sr.rpe}` : ''}</strong>
                      <small>${sr.volumen.toLocaleString('es-AR')} kg</small>
                    </div>
                  `).join('')}
                </div>
                ${ses.notaClase ? `<p class="det-ej-ses-nota">Nota: ${h(ses.notaClase)}</p>` : ''}
              </div>
            `).join('')}
          </div>

          <div class="modal-actions">
            <button type="button" class="btn-secondary" data-action="jump-evolucion-ej" data-ejercicio-id="${h(det.ej.id)}">Ver en Evolución</button>
            <button type="button" class="btn-primary" data-action="close-modal">Cerrar</button>
          </div>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'salud-dia') {
      const targetFecha = activeModal.fecha || Engine.todayISO();
      const pts = targetFecha.split('-').map(Number);
      const calMes = Engine.computeCalendarioSaludMes(state, pts[0], pts[1]);
      const diaInfo = calMes.dias.find(d => d.fecha === targetFecha) || {
        fecha: targetFecha,
        asistioGym: false,
        readiness: null,
        fotosCount: 0,
        nivelColor: 'vacio'
      };
      const fotosDia = (state.fotos || []).filter(f => !f.deleted && f.fecha === targetFecha);
      const rLog = diaInfo.readiness;
      const nivelLabel = {
        optimo: 'Día óptimo',
        moderado: 'Día exigido / regular',
        alerta: 'Molestia o fatiga',
        salud: 'Descanso registrado',
        vacio: 'Sin registros'
      }[diaInfo.nivelColor] || 'Resumen';

      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 480px;">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title" style="font-size: 17px;">Ficha del ${h(formatFechaDMY(targetFecha))}</h2>
              <span class="net-status" style="margin: 2px 0 0;">${h(Engine.diaDeLaSemana(targetFecha))} · ${h(nivelLabel)}</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal">${renderIcon('x')}</button>
          </div>

          <div class="salud-dia-badge ${diaInfo.asistioGym ? 'present' : 'absent'}">
            <span class="salud-dia-badge-icon">${diaInfo.asistioGym ? renderIcon('check') : renderIcon('calendar')}</span>
            <div style="min-width: 0; flex: 1;">
              <strong>${diaInfo.asistioGym ? 'Asistió al gimnasio' : 'Sin asistencia registrada'}</strong>
              <small>
                ${diaInfo.asistioGym
                  ? [
                      diaInfo.horaLlegada ? `Check-in ${h(diaInfo.horaLlegada)} hs` : '',
                      diaInfo.rutinaNombre ? h(diaInfo.rutinaNombre) : '',
                      diaInfo.seriesCount ? `${diaInfo.seriesCount} series` : '',
                      diaInfo.volumenKg ? `${diaInfo.volumenKg.toLocaleString('es-AR')} kg` : ''
                    ].filter(Boolean).join(' · ') || 'Presencia confirmada'
                  : 'Podés registrar cómo te sentiste ese día abajo.'}
              </small>
            </div>
          </div>

          <div class="card card-flat" style="gap: 8px; padding: 12px 14px;">
            <div class="row-between">
              <span class="section-title">Estado de Salud</span>
              <button type="button" class="btn-secondary btn-sm" data-action="edit-salud-dia-desde-modal" data-date="${h(targetFecha)}">
                ${renderIcon('edit')} ${rLog ? 'Editar' : 'Cargar'}
              </button>
            </div>
            ${rLog ? `
              <div class="salud-dia-metrics">
                <div><span>Estado</span><strong>${h(rLog.estadoGeneral || 'Registrado')}</strong></div>
                <div><span>Energía</span><strong>${rLog.energia || 4}/5</strong></div>
                <div><span>Estrés</span><strong>${Number(rLog.estres) <= 1 ? 'Bajo' : (Number(rLog.estres) <= 3 ? 'Medio' : 'Alto')}</strong></div>
                <div><span>Sueño</span><strong>${Number(rLog.sueno) >= 4 ? '7 h+' : (Number(rLog.sueno) === 3 ? '6 h' : '≤ 5 h')}</strong></div>
              </div>
              ${rLog.zonaDolor ? `<p style="margin: 0; font-size: 12px; color: var(--accent-rose); font-weight: 600;">Molestia: ${h(rLog.zonaDolor)}</p>` : ''}
              ${rLog.observacionAlumno && rLog.observacionAlumno !== rLog.estadoGeneral ? `<p style="margin: 0; font-size: 12px; color: var(--text-muted);">Nota: ${h(rLog.observacionAlumno)}</p>` : ''}
            ` : `<p class="empty-hint" style="margin: 0;">Sin registro psicofísico para esta fecha.</p>`}
          </div>

          ${renderLocalPhotoBox(fotosDia, { fecha: targetFecha, origin: 'salud', compact: true })}

          <button type="button" class="btn-primary" data-action="close-modal">Listo</button>
        </div>
      `;
      return;
    }

    // MODAL 6: Prescripción de Movilidad Articular Específica
    if (activeModal.type === 'add-movilidad') {
      const catalogoMovilidad = (state.ejercicios || []).filter(e => !e.deleted && e.grupoMuscular === 'movilidad');
      overlay.innerHTML = `
        <div class="modal-card">
          <div class="card-header">
            <div>
                            <h2 class="modal-title">Agregar movilidad</h2>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>
          <form data-action="submit-movilidad" style="display: flex; flex-direction: column; gap: 12px;">
            <div class="form-group">
              <label class="form-label">Elegir del catálogo</label>
              <select id="mov-catalogo-select" class="form-input" data-action="select-movilidad-preset">
                ${catalogoMovilidad.map(m => `
                  <option value="${h(m.id)}" data-nombre="${h(m.nombre)}" data-series="${m.seriesSugeridas || 2}" data-reps="${h(m.repsSugeridas || '15')}" data-peso="${m.pesoSugerido || 0}" data-notas="${h(m.notas || '')}">
                    ${h(m.nombre)} (${m.seriesSugeridas || 2}×${h(m.repsSugeridas || '15')}${m.pesoSugerido ? ` · ${m.pesoSugerido}kg` : ''})
                  </option>
                `).join('')}
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">Nombre</label>
              <input type="text" id="mov-nombre" class="form-input" placeholder="Ej: Puente de glúteo uni, Gato - Camello..." value="Puente de Glúteo Unilateral" required>
            </div>
            <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px;">
              <div class="form-group">
                <label class="form-label">Series</label>
                <input type="number" id="mov-series" class="form-input" value="2" min="1" max="10">
              </div>
              <div class="form-group">
                <label class="form-label">Repeticiones</label>
                <input type="text" id="mov-reps" class="form-input" value="15" placeholder="Ej: 15">
              </div>
              <div class="form-group">
                <label class="form-label">Peso (kg)</label>
                <input type="text" id="mov-peso" class="form-input" value="15" placeholder="Ej: 15" inputmode="decimal" autocomplete="off" data-select-on-focus="1">
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">Indicación</label>
              <input type="text" id="mov-notas" class="form-input" value="Mantener 2 seg arriba contrayendo glúteo fuerte" placeholder="Ej: Mantener 2 seg arriba contrayendo glúteo">
            </div>
            <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px;">
              <button type="button" class="btn-secondary" data-action="close-modal">Cancelar</button>
              <button type="submit" class="btn-primary" style="width: auto;">Agregar</button>
            </div>
          </form>
        </div>
      `;
      return;
    }

    // MODAL 7: Constructor de Rutina AMRAP (Rutina dentro del día con múltiples ejercicios y tiempo)
    if (activeModal.type === 'amrap-builder') {
      const todosEjercicios = (state.ejercicios || []).filter(e => !e.deleted);
      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 640px;">
          <div class="card-header">
            <div>
                            <h2 class="modal-title">Circuito AMRAP</h2>
              <p style="font-size: 12px; color: var(--text-dim);">
                Agregá todos los ejercicios que componen tu bloque AMRAP de hoy y definí el tiempo de trabajo por ejercicio y el descanso entre ellos.
              </p>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>

          <div class="form-group">
            <label class="form-label">Nombre</label>
            <input type="text" id="amrap-nombre" class="form-input" value="${h(draftAmrap.nombre)}" placeholder="Ej: Rutina AMRAP Metabólica del Día">
          </div>

          <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px;">
            <div class="form-group">
              <label class="form-label">Trabajo (seg)</label>
              <input type="number" id="amrap-trabajo-seg" class="form-input" value="${draftAmrap.tiempoTrabajoSeg}" step="5" min="10">
            </div>
            <div class="form-group">
              <label class="form-label">Descanso (seg)</label>
              <input type="number" id="amrap-descanso-seg" class="form-input" value="${draftAmrap.tiempoDescansoSeg}" step="5" min="0">
            </div>
            <div class="form-group">
              <label class="form-label">Rondas</label>
              <input type="number" id="amrap-rondas" class="form-input" value="${draftAmrap.rondasObjetivo}" min="1" max="20">
            </div>
          </div>

          <!-- Agregar ejercicio al circuito AMRAP -->
          <div style="background: var(--bg-elevated); padding: 12px; border-radius: var(--radius-md); display: flex; gap: 8px; align-items: end; flex-wrap: wrap;">
            <div style="flex: 2; min-width: 180px;">
              <label class="form-label" style="font-size: 10px;">Sumar ejercicio del catálogo al AMRAP</label>
              <select id="amrap-add-ej-select" class="form-input" style="min-height: 38px;">
                ${todosEjercicios.map(e => `
                  <option value="${h(e.id)}" ${e.grupoMuscular === 'amrap' ? 'selected' : ''}>
                    [${h(e.grupoMuscular.toUpperCase())}] ${h(e.nombre)}
                  </option>
                `).join('')}
              </select>
            </div>
            <div style="flex: 1; min-width: 100px;">
              <label class="form-label" style="font-size: 10px;">Reps / Meta</label>
              <input type="text" id="amrap-add-ej-reps" class="form-input" value="12 reps" style="min-height: 38px;">
            </div>
            <button type="button" class="btn-primary" data-action="add-ej-to-draft-amrap" style="width: auto; min-height: 38px; padding: 0 14px;">
              + Sumar al AMRAP
            </button>
          </div>

          <!-- Lista de ejercicios en el AMRAP -->
          <div style="display: flex; flex-direction: column; gap: 6px; max-height: 220px; overflow-y: auto;">
            ${draftAmrap.ejercicios.length === 0 ? `
              <p style="font-size: 12px; color: var(--text-dim); text-align: center; padding: 12px;">Sin ejercicios en el AMRAP. Sumá todos los ejercicios que quieras arriba.</p>
            ` : draftAmrap.ejercicios.map((ae, idx) => `
              <div style="display: flex; justify-content: space-between; align-items: center; background: var(--bg-elevated); padding: 10px 12px; border-radius: var(--radius-sm); font-size: 13px;">
                <div>
                  <strong style="color: var(--text-main);">${idx + 1}. ${h(ae.nombre)}</strong>
                  <span style="font-size: 11.5px; color: var(--text-dim); font-family: var(--font-mono); margin-left: 8px;">${h(ae.repsObjetivo)}</span>
                </div>
                <div style="display: flex; align-items: center; gap: 6px;">
                  <button type="button" class="btn-eye-icon" data-action="view-ejercicio" data-ejercicio-id="${h(ae.ejercicioId)}" title="Ver posición inicial y final">${renderIcon('eye')}</button>
                  <button type="button" data-action="remove-draft-amrap-ej" data-index="${idx}" style="color: var(--text-dim); font-weight: 900;">✕</button>
                </div>
              </div>
            `).join('')}
          </div>

          <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px;">
            <button type="button" class="btn-secondary" data-action="close-modal" style="width: auto;">Cancelar</button>
            <button type="button" class="btn-primary" data-action="save-amrap-block" style="width: auto;">
              ✓ Guardar Rutina AMRAP en Hoy
            </button>
          </div>
        </div>
      `;
      return;
    }

    // MODAL 8: Editar o Reemplazar un Ejercicio de la Sesión de Hoy
    if (activeModal.type === 'edit-sesion-ej') {
      const todosEjercicios = (state.ejercicios || []).filter(e => !e.deleted);
      overlay.innerHTML = `
        <div class="modal-card">
          <div class="modal-header-sticky">
            <div>
                            <h2 class="modal-title">Editar ejercicio</h2>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>

          <form data-action="submit-edit-sesion-ej" style="display: flex; flex-direction: column; gap: 12px;">
            <input type="hidden" id="edit-sesion-tr-id" value="${h(activeModal.entrenamientoId || '')}">
            <input type="hidden" id="edit-sesion-old-ej-id" value="${h(activeModal.ejercicioId || '')}">

            <div class="form-group">
              <label class="form-label">Ejercicio</label>
              <select id="edit-sesion-new-ej-id" class="form-input">
                ${todosEjercicios.map(e => `
                  <option value="${h(e.id)}" ${e.id === activeModal.ejercicioId ? 'selected' : ''}>
                    [${h(e.grupoMuscular.toUpperCase())}] ${h(e.nombre)}
                  </option>
                `).join('')}
              </select>
            </div>

            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
              <div class="form-group">
                <label class="form-label">Series</label>
                <input type="number" id="edit-sesion-series" class="form-input" value="${h(activeModal.series || '3')}" min="1" max="15">
              </div>
              <div class="form-group">
                <label class="form-label">Repeticiones</label>
                <input type="text" id="edit-sesion-reps" class="form-input" value="${h(activeModal.reps || '8-12')}" placeholder="Ej: 8-12">
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">Nota</label>
              <input type="text" id="edit-sesion-notas" class="form-input" value="${h(activeModal.notas || '')}" placeholder="Ej: Controlar bajada 2 segundos">
            </div>

            <div style="display: flex; justify-content: space-between; gap: 8px; margin-top: 4px; flex-wrap: wrap;">
              <button type="button" class="btn-secondary" data-action="delete-sesion-ej" data-ejercicio-id="${h(activeModal.ejercicioId || '')}" data-entrenamiento-id="${h(activeModal.entrenamientoId || '')}" style="width: auto; color: var(--accent-rose); border-color: rgba(239,68,68,0.4);">
                ✕ Quitar de Hoy
              </button>
              <div style="display: flex; gap: 8px;">
                <button type="button" class="btn-secondary" data-action="close-modal" style="width: auto;">Cancelar</button>
                <button type="submit" class="btn-primary" style="width: auto;">Guardar</button>
              </div>
            </div>
          </form>
        </div>
      `;
      return;
    }

    // MODAL 8b: Resumen al terminar la sesión
    if (activeModal.type === 'resumen-sesion') {
      const r = Engine.resumenEntrenamiento(state, activeModal.entrenamientoId);
      if (!r) { activeModal = null; overlay.remove(); return; }
      const dur = r.duracionMin != null ? `${r.duracionMin} min` : '—';
      const textoShare = `Entrenamiento ${r.fecha}\n${dur} · ${r.series} series · ${Math.round(r.volumen).toLocaleString('es-AR')} kg movidos` +
        (r.prs.length ? `\nRécords: ${r.prs.map(p => `${p.nombre} ${p.pesoKg} kg × ${p.reps}`).join(', ')}` : '') +
        `\n${r.ejercicios.map(e => `• ${e.nombre}: ${e.series} series${e.mejor ? ` · mejor ${e.mejor.pesoKg} kg × ${e.mejor.reps}` : ''}`).join('\n')}\n— Fitness MiniApp`;
      overlay.innerHTML = `
        <div class="modal-card resumen-card">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title">${r.prs.length ? 'Excelente sesión' : 'Buen trabajo'}</h2>
              <span class="net-status on" style="margin: 2px 0 0;"><i></i>Sesión guardada</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>
          <div class="resumen-kpis">
            <div><span>Duración</span><strong>${h(dur)}</strong></div>
            <div><span>Series</span><strong>${r.series}</strong></div>
            <div><span>Volumen</span><strong>${Math.round(r.volumen).toLocaleString('es-AR')} <small>kg</small></strong></div>
          </div>
          ${r.prs.length ? `<div class="resumen-prs">${r.prs.map(p => `<div><strong>PR · ${h(p.nombre)}</strong>: ${p.tipo === 'peso' ? `nuevo peso máximo ${p.pesoKg} kg × ${p.reps}${p.previo ? ` (antes ${p.previo} kg)` : ''}` : `${p.pesoKg} kg × ${p.reps} → 1RM estimado ${p.rm} kg${p.previo ? ` (antes ${p.previo})` : ' (primer registro)'}`}</div>`).join('')}</div>` : ''}
          <div class="resumen-list">
            ${r.ejercicios.length ? r.ejercicios.map(e => `
              <div class="resumen-row">
                <span>${h(e.nombre)}${e.pr ? ' (PR)' : ''}</span>
                <span class="mono">${e.series} × ${e.mejor ? `${e.mejor.pesoKg} kg · ${e.mejor.reps} reps` : '—'}</span>
              </div>`).join('') : '<p style="font-size: 13px; color: var(--text-dim);">No se registraron series en esta sesión.</p>'}
          </div>
          <div class="form-group" style="margin-top: 8px;">
            <label class="form-label" for="resumen-nota">¿Cómo te sentiste? (opcional)</label>
            <textarea id="resumen-nota" class="form-input" rows="2" placeholder="Ej: hombro derecho molestó en el press, bajar peso la próxima">${h(r.entrenamiento.notas || '')}</textarea>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn-secondary" data-action="share-resumen" data-texto="${h(textoShare)}">Compartir</button>
            <button type="button" class="btn-primary" data-action="save-session-note" data-entrenamiento-id="${h(r.entrenamiento.id)}">Listo</button>
          </div>
        </div>
      `;
      return;
    }

    // MODAL 9: Buzón de Sugerencias (Simplificado, sin listado inferior ni botón WhatsApp, y botón unificado de Foto)
    if (activeModal.type === 'apariencia') {
      const prevScroll = overlay.querySelector('.modal-card') ? overlay.querySelector('.modal-card').scrollTop : 0;
      overlay.innerHTML = `
        <div class="modal-card modal-sheet" style="max-width: 460px;">
          <div class="modal-header-sticky">
            <h2 class="modal-title">Apariencia</h2>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>
          ${renderAppearancePanel()}
        </div>
      `;
      const card = overlay.querySelector('.modal-card');
      if (card) card.scrollTop = prevScroll;
      return;
    }

    if (activeModal.type === 'share-app') {
      const appUrl = 'https://mi-gimnasio-eight.vercel.app';
      overlay.innerHTML = `
        <div class="modal-card modal-sheet" style="max-width: 440px;">
          <div class="modal-header-sticky">
            <h2 class="modal-title">Compartir con un amigo</h2>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>
          <div style="display: flex; flex-direction: column; gap: 12px;">
            <p class="text-sm text-muted" style="margin: 0;">Pasale este enlace para que use la app y la instale directo en la pantalla de inicio de su teléfono:</p>
            <div class="card" style="padding: 10px 12px; display: flex; align-items: center; justify-content: space-between; gap: 8px;">
              <code style="font-size: 12.5px; color: var(--text-main); word-break: break-all;">${h(appUrl)}</code>
            </div>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
              <button type="button" class="btn-secondary" data-action="copy-app-link" data-url="${h(appUrl)}">${renderIcon('copy')} Copiar enlace</button>
              <button type="button" class="btn-primary" data-action="native-share-app" data-url="${h(appUrl)}">${renderIcon('share')} Compartir</button>
            </div>
            <div class="card" style="padding: 12px; display: flex; flex-direction: column; gap: 10px;">
              <div>
                <strong style="font-size: 13px; color: var(--text-main);">iPhone (Safari)</strong>
                <ol class="text-sm text-muted" style="margin: 4px 0 0 18px; padding: 0; line-height: 1.45;">
                  <li>Abrí el enlace en <strong>Safari</strong>.</li>
                  <li>Tocá el botón <strong>Compartir</strong> (cuadrado con flecha hacia arriba).</li>
                  <li>Elegí <strong>"Agregar a inicio"</strong> y tocá <strong>Agregar</strong>.</li>
                </ol>
              </div>
              <div style="border-top: 1px solid var(--border-subtle); padding-top: 8px;">
                <strong style="font-size: 13px; color: var(--text-main);">Android (Chrome)</strong>
                <ol class="text-sm text-muted" style="margin: 4px 0 0 18px; padding: 0; line-height: 1.45;">
                  <li>Abrí el enlace en <strong>Chrome</strong>.</li>
                  <li>Tocá el menú <strong>⋮</strong> arriba a la derecha.</li>
                  <li>Elegí <strong>"Instalar aplicación"</strong> o <strong>"Agregar a la pantalla principal"</strong>.</li>
                </ol>
              </div>
            </div>
          </div>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'perfil') {
      const user = Store.user || {};
      const st = Store.getState() || {};
      const avatarDraft = activeModal.avatar !== undefined ? activeModal.avatar : ((st.perfil && st.perfil.avatar) || '');
      const nombreDraft = activeModal.nombre !== undefined ? activeModal.nombre : (user.displayName || '');
      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 420px;">
          <div class="modal-header-sticky">
            <h2 class="modal-title">Mi perfil</h2>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>

          <form data-action="submit-perfil" class="perfil-form">
            <div class="perfil-avatar-edit">
              ${renderAvatar({ displayName: nombreDraft || user.username }, { perfil: { avatar: avatarDraft } }, 104)}
              <div class="perfil-avatar-actions">
                <label class="btn-secondary btn-sm">
                  ${renderIcon('camera')} ${avatarDraft ? 'Cambiar foto' : 'Subir foto'}
                  <input type="file" accept="image/*" data-change="upload-avatar" hidden>
                </label>
                ${avatarDraft ? `<button type="button" class="btn-link" data-action="remove-avatar-draft">Quitar foto</button>` : ''}
              </div>
            </div>

            <div class="form-group">
              <label class="form-label" for="perfil-nombre">Nombre</label>
              <input type="text" id="perfil-nombre" class="form-input" value="${h(nombreDraft)}" maxlength="40" placeholder="Cómo querés que te llamemos" required autocomplete="name">
            </div>

            <p class="form-hint">Tu usuario para ingresar sigue siendo <strong>@${h(user.username || '')}</strong>.</p>

            <div class="modal-actions">
              <button type="button" class="btn-secondary" data-action="close-modal">Cancelar</button>
              <button type="submit" class="btn-primary">Guardar</button>
            </div>
          </form>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'sugerencias') {
      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 460px; padding: 16px; gap: 12px;">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title">Enviar sugerencia</h2>
              <span class="net-status ${navigator.onLine ? 'on' : 'off'}"><i></i>${navigator.onLine ? 'En línea' : 'Sin conexión: se envía al volver la señal'}</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>

          <form data-action="submit-sugerencia" style="display: flex; flex-direction: column; gap: 10px;">
            <div class="form-group">
              <span class="form-label">Tipo de comentario</span>
              <div class="sug-cat-chips">
                ${[
                  ['bug', 'Error / Bug'],
                  ['ejercicio', 'Falta ejercicio'],
                  ['idea', 'Idea'],
                  ['confuso', 'Algo confuso']
                ].map(([catId, catLabel]) => `
                  <button type="button" class="chip chip-filter ${draftSugerenciaCategoria === catId ? 'active' : ''}" data-action="set-sugerencia-cat" data-cat="${catId}">${catLabel}</button>
                `).join('')}
              </div>
            </div>
            <div class="form-group">
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
                <label class="form-label" for="sug-mensaje">¿Qué mejorarías?</label>
                <button type="button" class="btn-dictar ${isDictatingSugerencia ? 'listening' : ''}" data-action="dictar-sugerencia" style="padding: 5px 10px; font-size: 12px !important; display:inline-flex; align-items:center; gap:5px;">
                  ${renderIcon('mic')} ${isDictatingSugerencia ? 'Detener' : 'Dictar'}
                </button>
              </div>
              <textarea id="sug-mensaje" class="form-input" rows="4" placeholder="Escribí o dictá tu sugerencia... (adjuntamos versión y pantalla para ayudarte rápido)" required>${h(draftSugerenciaTexto)}</textarea>
            </div>

            <!-- Botón Único de Foto (despliega las 2 opciones: Adjuntar o Pegar) -->
            <div class="form-group">
              <button type="button" class="btn-secondary" data-action="toggle-photo-options" style="justify-content: center; gap: 6px;">
                ${renderIcon('camera')} Agregar foto${draftSugerenciaCapturas.length > 0 ? ` (${draftSugerenciaCapturas.length})` : ''} ${showPhotoOptions ? renderIcon('chevronUp') : renderIcon('chevronDown')}
              </button>

              ${showPhotoOptions ? `
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; background: var(--bg-elevated); padding: 8px; border-radius: var(--radius-md); border: 1px solid var(--border-subtle);">
                  <label class="btn-secondary btn-sm" style="cursor: pointer; width: 100% !important; justify-content: center;">
                    ${renderIcon('camera')} Galería o cámara
                    <input type="file" accept="image/*" multiple data-action="upload-sugerencia-capturas" style="display: none;">
                  </label>
                  <button type="button" class="btn-secondary btn-sm" data-action="paste-clipboard-image" style="width: 100% !important; justify-content: center;">
                    ${renderIcon('clipboard')} Pegar copiada
                  </button>
                </div>
              ` : ''}

              ${draftSugerenciaCapturas.length > 0 ? `
                <div class="sug-capturas-grid" style="margin-top: 6px;">
                  ${draftSugerenciaCapturas.map((cap, cIdx) => `
                    <div class="sug-captura-thumb">
                      <img src="${cap}" alt="Captura ${cIdx + 1}">
                      <button type="button" class="sug-captura-remove" data-action="remove-draft-sug-captura" data-index="${cIdx}" title="Quitar captura">✕</button>
                    </div>
                  `).join('')}
                </div>
              ` : ''}
            </div>

            <div class="modal-actions">
              <button type="button" class="btn-secondary" data-action="close-modal">Cancelar</button>
              <button type="submit" class="btn-primary">Enviar</button>
            </div>
          </form>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'entrada-estandar') {
      const std = Engine.getEntradaEstandar(state);
      const sesionAbierta = Boolean(Engine.getEntrenamientoActivo(state));
      const ejAll = [...(Engine.CATALOGO_EJERCICIOS || []), ...(state.ejercicios || [])];
      const renderStdList = (seg, items) => {
        if (!items || items.length === 0) {
          return `<p class="empty-hint" style="margin: 4px 0;">Sin ejercicios en ${seg === 'activacion' ? 'Activación' : 'Movilidad'}.</p>`;
        }
        return `
          <div class="estandar-list">
            ${items.map((item, idx) => {
              const ejRef = ejAll.find(e => e.id === item.ejercicioId);
              const media = ejRef ? Engine.resolveEjercicioMedia(ejRef) : {};
              return `
                <div class="estandar-row">
                  ${media.illustrationUrl ? `<img class="check-row-img" src="${h(media.illustrationUrl)}" alt="" loading="lazy">` : ''}
                  <div class="check-row-text">
                    <strong>${h(item.nombre)}</strong>
                    <small>${String(item.repsObjetivo || '').includes('×') ? h(item.repsObjetivo) : `${item.seriesObjetivo || 2} series × ${h(item.repsObjetivo || '10')}`}${Number(item.pesoObjetivo) > 0 ? ` · ${item.pesoObjetivo} kg` : ''}</small>
                  </div>
                  <div class="estandar-row-btns">
                    <button type="button" class="btn-icon-action" data-action="estandar-move-item" data-segmento="${seg}" data-ejercicio-id="${h(item.ejercicioId)}" data-dir="up" ${idx === 0 ? 'disabled' : ''} title="Subir">${renderIcon('chevronUp')}</button>
                    <button type="button" class="btn-icon-action" data-action="estandar-move-item" data-segmento="${seg}" data-ejercicio-id="${h(item.ejercicioId)}" data-dir="down" ${idx === items.length - 1 ? 'disabled' : ''} title="Bajar">${renderIcon('chevronDown')}</button>
                    <button type="button" class="btn-icon-action" data-action="open-edit-estandar-item" data-segmento="${seg}" data-ejercicio-id="${h(item.ejercicioId)}" title="Editar">${renderIcon('edit')}</button>
                    <button type="button" class="btn-icon-action danger" data-action="estandar-remove-item" data-segmento="${seg}" data-ejercicio-id="${h(item.ejercicioId)}" title="Quitar">${renderIcon('x')}</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `;
      };

      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 500px; padding: 16px; gap: 12px;">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title">Activación y Movilidad estándar</h2>
              <span class="net-status" style="margin: 0;">Se precarga destildada al iniciar cada sesión</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="close-modal" title="Cerrar">${renderIcon('x')}</button>
          </div>

          <div class="entrada-estandar-sec">
            <div class="row-between">
              <strong style="font-size: 13.5px;">Activación (${std.activacion.length})</strong>
              <button type="button" class="btn-secondary btn-sm" data-action="open-catalog-picker" data-mode="estandar-activacion" data-bloque="activacion" data-filter-group="activacion">
                ${renderIcon('plus')} Agregar
              </button>
            </div>
            ${renderStdList('activacion', std.activacion)}
          </div>

          <div class="entrada-estandar-sec">
            <div class="row-between">
              <strong style="font-size: 13.5px;">Movilidad (${std.movilidad.length})</strong>
              <button type="button" class="btn-secondary btn-sm" data-action="open-catalog-picker" data-mode="estandar-movilidad" data-bloque="movilidad" data-filter-group="movilidad">
                ${renderIcon('plus')} Agregar
              </button>
            </div>
            ${renderStdList('movilidad', std.movilidad)}
          </div>

          <div class="modal-actions">
            ${sesionAbierta ? `<button type="button" class="btn-secondary" data-action="apply-estandar-to-today">Cargar en sesión actual</button>` : ''}
            <button type="button" class="btn-primary" data-action="close-modal">Listo</button>
          </div>
        </div>
      `;
      return;
    }

    if (activeModal.type === 'edit-estandar-item') {
      const seg = activeModal.segmento === 'movilidad' ? 'movilidad' : 'activacion';
      const std = Engine.getEntradaEstandar(state);
      const item = (std[seg] || []).find(x => x.ejercicioId === activeModal.ejercicioId);
      if (!item) {
        activeModal = { type: 'entrada-estandar' };
        renderModals();
        return;
      }
      const mostrarPeso = seg === 'movilidad' || Number(item.pesoObjetivo) > 0;
      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 420px; padding: 16px; gap: 12px;">
          <div class="modal-header-sticky">
            <div>
              <h2 class="modal-title">${h(item.nombre)}</h2>
              <span class="net-status" style="margin: 0;">${seg === 'movilidad' ? 'Movilidad estándar' : 'Activación estándar'}</span>
            </div>
            <button type="button" class="btn-close-modal" data-action="open-entrada-estandar-modal" title="Volver">${renderIcon('x')}</button>
          </div>
          <form data-action="submit-edit-estandar-item" style="display: flex; flex-direction: column; gap: 10px;">
            <div class="picker-params" style="grid-template-columns: ${mostrarPeso ? 'repeat(3, 1fr)' : 'repeat(2, 1fr)'};">
              <label><span>Series</span><input type="number" id="std-item-series" class="form-input" value="${h(String(item.seriesObjetivo || 2))}" min="1" max="12" inputmode="numeric" required></label>
              <label><span>Reps / tiempo</span><input type="text" id="std-item-reps" class="form-input" value="${h(String(item.repsObjetivo || '10'))}" required></label>
              ${mostrarPeso ? `<label><span>Peso (kg)</span><input type="text" id="std-item-peso" class="form-input" value="${h(String(item.pesoObjetivo || 0))}" inputmode="decimal" data-select-on-focus="1"></label>` : ''}
            </div>
            <label class="form-group">
              <span class="form-label">Notas (opcional)</span>
              <input type="text" id="std-item-notas" class="form-input" value="${h(item.notas || '')}" placeholder="Ej. pausa de 2s, banda verde">
            </label>
            <div class="modal-actions">
              <button type="button" class="btn-secondary" data-action="open-entrada-estandar-modal">Cancelar</button>
              <button type="submit" class="btn-primary">Guardar</button>
            </div>
          </form>
        </div>
      `;
      return;
    }
    }
  }

  // ==========================================
  // 10. RENDER PRINCIPAL ADAPTATIVO (SIN SELECTOR MANUAL)
  // ==========================================
  function render() {
    renderPendiente = false;
    const root = document.getElementById('app-root');
    if (!root) return;
    // Nunca redibujar en medio de un arrastre: el aviso de sincronización que llega ~0,5 s después
    // de guardar reemplazaba la tarjeta que el dedo estaba moviendo y el orden no se guardaba.
    if (dragState) {
      renderPendiente = true;
      return;
    }

    const user = Store.user;
    const state = Store.getState();

    if (!user) {
      root.innerHTML = renderAuthView() + `<div id="toast-container"></div>`;
      renderModals();
      return;
    }

    // Preservar los borradores del Check-in y de la Ficha Física antes de re-renderizar
    if (skipNextSaludCapture) {
      skipNextSaludCapture = false;
    } else {
      captureSaludDraftsFromDOM();
    }

    // Detección automática estricta: PC abre PC, Celular abre Celular
    layoutMode = getAutoLayoutMode();

    const entNow = Engine.getEntrenamientoActivo(state);
    const currentViewKey = [
      layoutMode,
      isDocenteView() ? `doc:${docenteSubTab}:${selectedAlumnoUsername || ''}` : activeTab,
      entNow ? entNow.id : 'none',
      entNow && entNow.modulosConfig ? entNow.modulosConfig.pasoActual : ''
    ].join('|');
    const preserveScroll = currentViewKey === lastRenderViewKey;
    const prevWindowY = preserveScroll ? (window.scrollY || document.documentElement.scrollTop || 0) : 0;
    const savedScrolls = [];
    if (preserveScroll) {
      ['.onepage-scroll-list', '.rutina-compact-list', '.pc-main', '.salud-scroll', '.historico-scroll', '.docente-main-scroll'].forEach(sel => {
        root.querySelectorAll(sel).forEach((el, idx) => {
          savedScrolls.push({ sel, idx, top: el.scrollTop });
        });
      });
    }

    let bodyHtml = '';
    if (layoutMode === 'phone-docente') {
      bodyHtml = renderDocentePhoneLayout(user);
    } else if (layoutMode === 'pc-docente') {
      bodyHtml = renderDocentePCLayout(user);
    } else if (layoutMode === 'phone-alumno') {
      bodyHtml = renderTraineePhoneLayout(state, user);
    } else if (layoutMode === 'pc-alumno') {
      bodyHtml = renderTraineePCLayout(state, user);
    } else {
      bodyHtml = renderDocentePCLayout(user);
    }

    root.innerHTML = `
      ${bodyHtml}
      <div id="floating-timer-container"></div>
      <div id="toast-container"></div>
    `;

    renderFloatingTimer();
    const openFormModalTypes = ['docente-edit-ej-dia', 'link-alumno-modal', 'rutina-builder', 'custom-ejercicio', 'perfil', 'sugerencias', 'change-pin'];
    const existingFormModal = Boolean(
      document.getElementById('modal-overlay')?.firstElementChild
      && activeModal
      && openFormModalTypes.includes(activeModal.type)
    );
    if (!existingFormModal) {
      renderModals();
    }
    initDragSort();

    if (preserveScroll) {
      savedScrolls.forEach(({ sel, idx, top }) => {
        const list = root.querySelectorAll(sel);
        if (list[idx]) list[idx].scrollTop = top;
      });
      if (prevWindowY > 0) window.scrollTo(0, prevWindowY);
    }
    lastRenderViewKey = currentViewKey;
    syncWakeLock(Boolean(state && state.entrenamientoActivoId));
  }

  // ==========================================
  // 10b. PANTALLA ENCENDIDA DURANTE LA SESIÓN (Wake Lock)
  // ==========================================
  let wakeLock = null;
  async function syncWakeLock(activo) {
    try {
      if (!('wakeLock' in navigator)) return;
      if (activo && !wakeLock && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } else if (!activo && wakeLock) {
        await wakeLock.release();
        wakeLock = null;
      }
    } catch (_) { wakeLock = null; /* el navegador puede negarlo (batería baja, pestaña oculta) */ }
  }
  document.addEventListener('visibilitychange', () => {
    const st = Store.getState && Store.getState();
    if (document.visibilityState === 'visible' && st && st.entrenamientoActivoId) syncWakeLock(true);
  });

  // ==========================================
  // 10c. ARRASTRAR PARA ORDENAR (⋮⋮) — movilidad y ejercicios de la sesión
  // ==========================================
  function initDragSort() {
    document.querySelectorAll('[data-drag-handle]').forEach(handle => {
      if (handle.dataset.dragReady) return;
      handle.dataset.dragReady = '1';
      handle.addEventListener('pointerdown', onDragStart);
    });
  }
  function onDragStart(e) {
    const handle = e.currentTarget;
    const item = handle.closest('[data-drag-id]');
    const list = handle.closest('[data-drag-list]');
    if (!item || !list) return;
    e.preventDefault();
    try { handle.setPointerCapture(e.pointerId); } catch (_) {}
    const items = Array.from(list.querySelectorAll(':scope > [data-drag-id]'));
    dragState = { handle, item, list, items, startY: e.clientY, fromIndex: items.indexOf(item), toIndex: items.indexOf(item), moved: false, lastY: e.clientY };
    item.classList.add('dragging');
    document.body.classList.add('drag-active');
    if (navigator.vibrate) { try { navigator.vibrate(20); } catch (_) {} }
    handle.addEventListener('pointermove', onDragMove);
    handle.addEventListener('pointerup', onDragEnd);
    handle.addEventListener('pointercancel', onDragEnd);
  }
  function onDragMove(e) {
    if (!dragState) return;
    e.preventDefault();
    const dy = e.clientY - dragState.startY;
    dragState.lastY = e.clientY;
    if (Math.abs(dy) > 4) dragState.moved = true;
    dragState.item.style.transform = `translateY(${dy}px)`;
    // ¿Sobre qué ítem está el centro del que arrastro?
    const rect = dragState.item.getBoundingClientRect();
    const centro = rect.top + rect.height / 2;
    let to = dragState.fromIndex;
    dragState.items.forEach((other, i) => {
      if (other === dragState.item) return;
      const r = other.getBoundingClientRect();
      const mid = r.top + r.height / 2;
      if (i < dragState.fromIndex && centro < mid) to = Math.min(to, i);
      if (i > dragState.fromIndex && centro > mid) to = Math.max(to, i);
    });
    if (to !== dragState.toIndex) {
      dragState.toIndex = to;
      if (navigator.vibrate) { try { navigator.vibrate(8); } catch (_) {} }
    }
    dragState.items.forEach((other, i) => {
      if (other === dragState.item) return;
      let shift = 0;
      if (dragState.fromIndex < to && i > dragState.fromIndex && i <= to) shift = -rect.height - 8;
      if (dragState.fromIndex > to && i >= to && i < dragState.fromIndex) shift = rect.height + 8;
      other.style.transform = shift ? `translateY(${shift}px)` : '';
    });
    // Auto-scroll suave cerca de los bordes
    const margen = 70;
    const scroller = dragState.list.closest('.onepage-scroll-list') || dragState.list;
    const sr = scroller.getBoundingClientRect();
    if (e.clientY < sr.top + margen) scroller.scrollTop -= 10;
    else if (e.clientY > sr.bottom - margen) scroller.scrollTop += 10;
  }
  function onDragEnd() {
    if (!dragState) return;
    const { handle, item, list, items, fromIndex, toIndex, moved } = dragState;
    handle.removeEventListener('pointermove', onDragMove);
    handle.removeEventListener('pointerup', onDragEnd);
    handle.removeEventListener('pointercancel', onDragEnd);
    items.forEach(x => { x.style.transform = ''; x.classList.remove('dragging'); });
    document.body.classList.remove('drag-active');
    dragState = null;
    if (!moved || toIndex === fromIndex) {
      if (renderPendiente) { renderPendiente = false; render(); }
      return;
    }
    renderPendiente = false;
    const tipo = list.getAttribute('data-drag-list');
    const id = item.getAttribute('data-drag-id');
    if (tipo === 'movilidad') {
      // La lista visible mezcla movilidad con fecha ("mov:") y agregados de la sesión ("ses:")
      const ordenMov = items.map(x => x.getAttribute('data-drag-id'));
      ordenMov.splice(fromIndex, 1);
      ordenMov.splice(toIndex, 0, id);
      const idsDe = pref => ordenMov.filter(x => x.startsWith(pref)).map(x => x.slice(pref.length));
      Store.commit(s => Engine.reordenarPorIds(Engine.reordenarPorIds(s, 'movilidad', idsDe('mov:')), 'ejerciciosSesionHoy', idsDe('ses:')));
    } else if (tipo === 'sesion') {
      const orden = items.map(x => x.getAttribute('data-drag-id'));
      orden.splice(fromIndex, 1);
      orden.splice(toIndex, 0, id);
      const entId = Store.getState().entrenamientoActivoId;
      Store.commit(s => Engine.ordenarEjerciciosSesion(s, entId, orden));
    }
    render();
  }

  function renderFloatingTimer() {
    const container = document.getElementById('floating-timer-container');
    if (container) container.innerHTML = '';
  }

  // ==========================================
  // 11. ACCIONES POR DELEGACIÓN (PROHIBIDO ONCLICK INLINE)
  // ==========================================
  const actions = {
    'switch-tab': el => {
      const tab = el.getAttribute('data-tab');
      if (tab) {
        captureSaludDraftsFromDOM();
        activeTab = tab;
        render();
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      }
    },

    'set-theme-pref': el => {
      const val = el.getAttribute('data-theme-val') || 'dark';
      if (Store.setThemePreference) {
        Store.setThemePreference(val);
      }
    },

    'set-aesthetic-pattern': el => {
      const pattern = el.getAttribute('data-pattern') || 'none';
      Store.setAestheticPreference({ bgPattern: pattern });
    },

    'set-aesthetic-accent': el => {
      const color = el.getAttribute('data-color') || '#3B82F6';
      Store.setAestheticPreference({ accentColor: color });
    },

    'reset-aesthetic-pref': () => {
      Store.resetAestheticPreference();
      showToast('Apariencia restablecida');
    },

    'check-app-update': () => {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistration().then(reg => {
          if (reg) {
            reg.update().then(() => {
              showToast(`✓ Versión actual v${APP_VERSION}. Buscando si hay nuevas versiones en GitHub/Vercel...`);
            });
          } else {
            showToast(`Versión v${APP_VERSION} al día.`);
          }
        }).catch(() => {
          showToast(`Versión v${APP_VERSION} instalada.`);
        });
      } else {
        showToast(`Versión v${APP_VERSION} al día.`);
      }
    },

    'quick-demo-login': el => {
      const username = el.getAttribute('data-username');
      const mode = el.getAttribute('data-mode');
      const res = Store.login(username, '1234', true);
      if (res.ok) {
        syncSaludDraftsWithState(Store.getState(), true);
        if (mode === 'pc-profesor') {
          Store.setVistaActiva('docente');
        }
        layoutMode = getAutoLayoutMode();
        showToast(`Sesión iniciada como ${res.user.displayName}`);
        render();
      }
    },

    'submit-login': async () => {
      const u = document.getElementById('login-username').value;
      const p = document.getElementById('login-pin').value;
      const res = typeof Store.loginAsync === 'function' ? await Store.loginAsync(u, p) : Store.login(u, p);
      if (res.ok) {
        syncSaludDraftsWithState(Store.getState(), true);
        layoutMode = getAutoLayoutMode();
        showToast(`¡Bienvenido, ${res.user.displayName}!`);
        render();
      } else {
        showToast(res.error || 'Error al iniciar sesión');
      }
    },

    'login-biometrics': async () => {
      const u = document.getElementById('login-username')?.value || 'juan';
      const res = await Store.loginWithBiometrics(u);
      if (res.ok) {
        syncSaludDraftsWithState(Store.getState(), true);
        showToast('✓ Acceso biométrico verificado');
        render();
      } else {
        showToast(res.error);
      }
    },

    'open-register-modal': () => {
      activeModal = { type: 'register' };
      renderModals();
    },

    'close-modal': () => {
      if (activeSpeechRecognition) {
        try { activeSpeechRecognition.abort(); } catch (_) {}
        try { activeSpeechRecognition.stop(); } catch (_) {}
        activeSpeechRecognition = null;
      }
      isDictatingSugerencia = false;
      if (activeModal && activeModal.type === 'view-ejercicio' && previousModal) {
        activeModal = previousModal;
        previousModal = null;
      } else {
        activeModal = null;
        previousModal = null;
        draftRutina.targetUsername = null;
      }
      renderModals();
    },

    'submit-register': () => {
      const termsEl = document.getElementById('reg-terms');
      if (termsEl && !termsEl.checked) {
        showToast('Debés aceptar las Bases, Privacidad y Aviso Médico para continuar.');
        return;
      }
      const role = document.getElementById('reg-role').value;
      const username = document.getElementById('reg-username').value;
      const displayName = document.getElementById('reg-display').value;
      const password = document.getElementById('reg-pin').value;

      const res = Store.register({ username, displayName, email: '', password, role });
      if (res.ok) {
        activeModal = null;
        syncSaludDraftsWithState(Store.getState(), true);
        layoutMode = getAutoLayoutMode();
        showToast(`¡Cuenta limpia creada! Código: ${res.user.codigoAlumno}`);
        render();
      } else {
        showToast(res.error);
      }
    },

    'logout': () => {
      Store.logout();
      // Que los borradores de Salud no queden con los datos del usuario anterior
      draftReadiness.userKey = null;
      draftPerfil.userKey = null;
      render();
    },

    'copy-alumno-code': el => {
      const code = el.getAttribute('data-code');
      if (navigator.clipboard && code) {
        navigator.clipboard.writeText(code);
      }
      showToast(`Código ${code} copiado. Pasáselo a tu profesor para vincular tu cuenta.`);
    },

    // --- CONSTRUCTOR DE RUTINAS CON CATÁLOGO ---
    'open-rutina-builder': el => {
      const targetUser = el.getAttribute('data-target-username') || null;
      draftRutina = {
        id: null,
        targetUsername: targetUser,
        nombre: '',
        dias: ['Lunes', 'Miércoles', 'Viernes'],
        horario: '19:00',
        ejercicios: []
      };
      activeModal = { type: 'rutina-builder' };
      renderModals();
    },

    'edit-rutina': el => {
      const rutinaId = el.getAttribute('data-rutina-id');
      const targetUser = el.getAttribute('data-target-username') || null;
      const st = targetUser ? Store.getUserState(targetUser) : Store.getState();
      const r = (st.rutinas || []).find(item => item.id === rutinaId);
      if (!r) return;

      draftRutina = {
        id: r.id,
        targetUsername: targetUser,
        nombre: r.nombre,
        dias: Array.isArray(r.dias) ? [...r.dias] : ['Lunes'],
        horario: r.horario || '19:00',
        ejercicios: Array.isArray(r.ejercicios) ? [...r.ejercicios] : []
      };
      activeModal = { type: 'rutina-builder' };
      renderModals();
    },

    'toggle-builder-dia': el => {
      const dia = el.getAttribute('data-dia');
      const nombreInput = document.getElementById('builder-rutina-nombre');
      const horarioInput = document.getElementById('builder-rutina-horario');
      if (nombreInput) draftRutina.nombre = nombreInput.value;
      if (horarioInput) draftRutina.horario = horarioInput.value;

      if (draftRutina.dias.includes(dia)) {
        draftRutina.dias = draftRutina.dias.filter(d => d !== dia);
      } else {
        draftRutina.dias.push(dia);
      }
      renderModals();
    },

    'open-catalog-from-builder': () => {
      const nombreInput = document.getElementById('builder-rutina-nombre');
      const horarioInput = document.getElementById('builder-rutina-horario');
      if (nombreInput) draftRutina.nombre = nombreInput.value;
      if (horarioInput) draftRutina.horario = horarioInput.value;

      activeModal = { type: 'catalog-picker', returnToBuilder: true };
      renderModals();
    },

    'remove-draft-ej': el => {
      const idx = Number(el.getAttribute('data-index'));
      draftRutina.ejercicios = draftRutina.ejercicios.filter((_, i) => i !== idx);
      renderModals();
    },

    'save-built-rutina': () => {
      const nombreInput = document.getElementById('builder-rutina-nombre');
      const horarioInput = document.getElementById('builder-rutina-horario');
      if (nombreInput) draftRutina.nombre = nombreInput.value.trim();
      if (horarioInput) draftRutina.horario = horarioInput.value;

      const payload = {
        id: draftRutina.id,
        nombre: draftRutina.nombre || 'Rutina Personalizada',
        dias: draftRutina.dias.length > 0 ? draftRutina.dias : ['Lunes'],
        horario: draftRutina.horario || '19:00',
        creadaPor: draftRutina.targetUsername ? 'Profesor' : 'Alumno',
        ejercicios: draftRutina.ejercicios
      };

      const mutator = st =>
        draftRutina.id ? Engine.actualizarRutina(st, payload) : Engine.crearRutina(st, payload);

      if (draftRutina.targetUsername) {
        Store.commitForUser(draftRutina.targetUsername, mutator);
        showToast('✓ Rutina establecida en la cuenta del alumno.');
      } else {
        Store.commit(mutator);
        showToast('✓ Rutina guardada con éxito.');
      }

      activeModal = null;
      draftRutina.targetUsername = null;
      render();
    },

    'open-catalog-picker': el => {
      catalogoBusqueda = '';
      const mode = el.getAttribute('data-mode') || 'workout';
      const filterGroup = el.getAttribute('data-filter-group');
      if (filterGroup) {
        catalogoFiltroGrupo = filterGroup;
      }
      const bloque = el.getAttribute('data-bloque') || null;
      const rutinaId = el.getAttribute('data-rutina-id') || null;
      const amrapId = el.getAttribute('data-amrap-id') || null;
      const targetUser = el.getAttribute('data-target-username') || null;
      draftRutina.targetUsername = targetUser;
      activeModal = { type: 'catalog-picker', mode, bloque, rutinaId, amrapId, targetUser };
      renderModals();
    },

    'apply-starter-template': el => {
      const tplId = el.getAttribute('data-template-id');
      if (!tplId) return;
      Store.commit(s => Engine.aplicarPlantillaInicio(s, tplId));
      showToast('✓ Plantilla agregada a tus rutinas');
      render();
    },

    'save-today-as-routine': () => {
      const st = Store.getState();
      const entActivo = Engine.getEntrenamientoActivo(st);
      if (!entActivo) {
        showToast('No tenés un entrenamiento activo.');
        return;
      }
      const nombre = `Rutina de ${Engine.diaDeLaSemana(Engine.todayISO())}`;
      Store.commit(s => Engine.guardarSesionComoRutina(s, nombre));
      showToast('✓ Rutina guardada');
      render();
    },

    'filter-catalog-modal': el => {
      catalogoFiltroGrupo = el.getAttribute('data-group') || 'todos';
      resetPickerScroll = true;
      renderModals();
    },

    'filter-catalog-group': el => {
      catalogoFiltroGrupo = el.getAttribute('data-group') || 'todos';
      render();
    },

    'pick-catalog-exercise': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      const seriesObj = Number(document.getElementById('picker-series')?.value) || 3;
      const repsObj = document.getElementById('picker-reps')?.value || '8-12';
      const pesoObj = Engine.parseDecimal(document.getElementById('picker-peso')?.value, 0);

      const st = Store.getState();
      const ejObj = (st.ejercicios || []).find(e => e.id === ejId)
        || Engine.CATALOGO_EJERCICIOS.find(e => e.id === ejId)
        || { id: ejId, nombre: 'Ejercicio', grupoMuscular: 'pecho', equipo: 'barra', notas: '' };

      // Caso 1: Veníamos del constructor de rutina
      if (activeModal && activeModal.returnToBuilder) {
        draftRutina.ejercicios.push({
          ejercicioId: ejId,
          nombre: ejObj.nombre,
          seriesObjetivo: seriesObj,
          repsObjetivo: repsObj
        });
        activeModal = { type: 'rutina-builder' };
        renderModals();
        showToast('+ Ejercicio sumado a la rutina');
        return;
      }

      // Caso 2: Agregar directo a una rutina ya creada (Alumno o Profesor)
      if (activeModal && activeModal.mode === 'append-to-rutina' && activeModal.rutinaId) {
        const rId = activeModal.rutinaId;
        const tUser = activeModal.targetUser;
        const mutator = s =>
          Engine.agregarEjercicioARutina(s, rId, {
            ejercicioId: ejId,
            nombre: ejObj.nombre,
            seriesObjetivo: seriesObj,
            repsObjetivo: repsObj
          });

        if (tUser) {
          Store.commitForUser(tUser, mutator);
        } else {
          Store.commit(mutator);
        }
        activeModal = null;
        showToast('✓ Ejercicio del catálogo agregado a la rutina.');
        render();
        return;
      }

      // Caso 2B: Agregar ejercicio dentro de una rutina AMRAP activa del día
      if (activeModal && activeModal.mode === 'append-to-amrap' && activeModal.amrapId) {
        const targetAmrapId = activeModal.amrapId;
        Store.commit(s =>
          Engine.agregarEjercicioABloqueAmrap(s, targetAmrapId, {
            ejercicioId: ejObj.id,
            nombre: ejObj.nombre,
            repsObjetivo: repsObj || ejObj.repsSugeridas || '12 reps'
          })
        );
        activeModal = null;
        showToast(`✓ "${ejObj.nombre}" sumado a la rutina AMRAP del día.`);
        render();
        return;
      }

      // Caso 2C: Agregar ejercicio al día del alumno desde Vista Docente
      if (activeModal && activeModal.mode === 'docente-day' && activeModal.targetUser) {
        const tUser = activeModal.targetUser;
        const destinoBloque = activeModal.bloque || 'A';
        Store.commitForUser(tUser, s =>
          Engine.docenteGuardarEjercicioDelDia(s, {
            ejercicioId: ejObj.id,
            bloque: destinoBloque,
            seriesObjetivo: seriesObj || ejObj.seriesSugeridas || (destinoBloque === 'activacion' || destinoBloque === 'movilidad' ? 2 : 3),
            repsObjetivo: repsObj || ejObj.repsSugeridas || '8-12',
            pesoObjetivo: pesoObj || 0,
            notas: ejObj.notas || ''
          })
        );
        activeModal = null;
        showToast(`✓ "${ejObj.nombre}" agregado al día del alumno.`);
        render();
        return;
      }

      // Caso 2D: Agregar ejercicio a la Activación / Movilidad estándar
      if (activeModal && (activeModal.mode === 'estandar-activacion' || activeModal.mode === 'estandar-movilidad')) {
        const segStd = activeModal.mode === 'estandar-movilidad' ? 'movilidad' : 'activacion';
        Store.commit(s =>
          Engine.agregarAEntradaEstandar(s, segStd, {
            ejercicioId: ejObj.id,
            nombre: ejObj.nombre,
            seriesObjetivo: seriesObj || ejObj.seriesSugeridas || 2,
            repsObjetivo: repsObj || ejObj.repsSugeridas || '12',
            pesoObjetivo: pesoObj || 0,
            notas: ejObj.notas || ''
          })
        );
        activeModal = { type: 'entrada-estandar' };
        showToast(`✓ "${ejObj.nombre}" guardado en ${segStd === 'movilidad' ? 'Movilidad' : 'Activación'} estándar.`);
        render();
        return;
      }

      // Caso 3: Agregar a la rutina/módulo de hoy
      const targetBloque = (activeModal && activeModal.bloque)
        || (ejObj.grupoMuscular === 'activacion' ? 'activacion' : (ejObj.grupoMuscular === 'movilidad' ? 'movilidad' : 'A'));
      const targetSeg = targetBloque === 'activacion' ? 'activacion' : (targetBloque === 'movilidad' ? 'movilidad' : 'entrenamiento');

      Store.commit(s => {
        let next = s;
        if (!next.entrenamientoActivoId) {
          next = Engine.iniciarEntrenamiento(next, null);
        }

        next = Engine.agregarEjercicioASesion(next, next.entrenamientoActivoId, {
          ejercicioId: ejObj.id,
          segmento: targetSeg,
          bloque: targetBloque,
          seriesObjetivo: seriesObj || ejObj.seriesSugeridas || 3,
          repsObjetivo: repsObj || ejObj.repsSugeridas || '8-10',
          pesoObjetivo: pesoObj || 0,
          notas: ejObj.notas || ''
        });
        return next;
      });

      activeModal = null;
      activeTab = 'hoy';
      showToast(`✓ "${ejObj.nombre}" añadido.`);
      render();
    },

    'add-catalog-to-today': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      const st = Store.getState();
      const ejObj = (st.ejercicios || []).find(e => e.id === ejId)
        || Engine.CATALOGO_EJERCICIOS.find(e => e.id === ejId);
      if (!ejObj) return;

      Store.commit(s => {
        let next = s;
        if (!next.entrenamientoActivoId) {
          next = Engine.iniciarEntrenamiento(next, null);
        }
        if (ejObj.grupoMuscular === 'amrap' || ejObj.esAmrap) {
          return Engine.agregarBloqueAmrap(next, {
            nombre: `Rutina AMRAP · ${ejObj.nombre}`,
            tiempoTrabajoSeg: ejObj.tiempoTrabajoSeg || 40,
            tiempoDescansoSeg: ejObj.tiempoDescansoSeg || 20,
            rondasObjetivo: 4,
            ejercicios: [{ ejercicioId: ejObj.id, nombre: ejObj.nombre, repsObjetivo: ejObj.repsSugeridas || 'Máx reps' }]
          });
        }
        const destinoBloque = ejObj.grupoMuscular === 'activacion'
          ? 'activacion'
          : (ejObj.grupoMuscular === 'movilidad' ? 'movilidad' : 'A');
        const destinoSeg = destinoBloque === 'activacion'
          ? 'activacion'
          : (destinoBloque === 'movilidad' ? 'movilidad' : 'entrenamiento');
        return Engine.agregarEjercicioASesion(next, next.entrenamientoActivoId, {
          ejercicioId: ejObj.id,
          segmento: destinoSeg,
          bloque: destinoBloque,
          seriesObjetivo: ejObj.seriesSugeridas || 3,
          repsObjetivo: ejObj.repsSugeridas || '8-10',
          notas: ejObj.notas || ''
        });
      });

      activeTab = 'hoy';
      showToast(`✓ "${ejObj.nombre}" añadido a la rutina de hoy.`);
      render();
    },

    'remove-ej-from-rutina': el => {
      const rId = el.getAttribute('data-rutina-id');
      const idx = Number(el.getAttribute('data-index'));
      const tUser = el.getAttribute('data-target-username');
      if (tUser) {
        Store.commitForUser(tUser, s => Engine.quitarEjercicioDeRutina(s, rId, idx));
      } else {
        Store.commit(s => Engine.quitarEjercicioDeRutina(s, rId, idx));
      }
      showToast('Ejercicio quitado de la rutina.');
      render();
    },

    'delete-rutina': el => {
      const rId = el.getAttribute('data-rutina-id');
      const tUser = el.getAttribute('data-target-username');
      if (tUser) {
        Store.commitForUser(tUser, s => Engine.borrarRutina(s, rId));
      } else {
        Store.commit(s => Engine.borrarRutina(s, rId));
      }
      showToast('Rutina eliminada.');
      render();
    },

    'open-create-custom-ejercicio': el => {
      const targetBloque = (el && el.getAttribute('data-bloque')) || (activeModal && activeModal.bloque) || null;
      const defaultGrupo = (el && el.getAttribute('data-grupo')) || '';
      const fromPicker = el && el.getAttribute('data-from-picker') === 'true';
      const returnContext = (fromPicker && activeModal && activeModal.type === 'catalog-picker')
        ? { ...activeModal }
        : null;
      activeModal = { type: 'create-custom-ejercicio', targetBloque, defaultGrupo, returnContext };
      renderModals();
    },

    'submit-custom-ejercicio': () => {
      const nombre = document.getElementById('custom-ej-nombre').value.trim();
      if (!nombre) return;
      const grupoMuscular = document.getElementById('custom-ej-grupo').value;
      const equipo = document.getElementById('custom-ej-equipo').value;
      const musculoActivo = (document.getElementById('custom-ej-musculo')?.value || '').trim();
      const seriesSugeridas = Math.max(1, parseInt(document.getElementById('custom-ej-series')?.value, 10) || (grupoMuscular === 'activacion' || grupoMuscular === 'movilidad' ? 2 : 3));
      const repsSugeridas = (document.getElementById('custom-ej-reps')?.value || '').trim() || (grupoMuscular === 'activacion' || grupoMuscular === 'movilidad' ? '12' : '8-12');
      const patronMovimiento = 'pendiente';
      const notas = document.getElementById('custom-ej-notas').value;

      const ctx = activeModal && activeModal.returnContext;
      const targetBloqueAttr = activeModal && activeModal.targetBloque;

      Store.commit(s => Engine.crearEjercicio(s, {
        nombre,
        grupoMuscular,
        equipo,
        musculoActivo,
        patronMovimiento,
        seriesSugeridas,
        repsSugeridas,
        notas
      }));
      const stAfter = Store.getState();
      const newEjId = stAfter.lastCreatedEjercicioId || ((stAfter.ejercicios && stAfter.ejercicios[stAfter.ejercicios.length - 1]) || {}).id;
      if (typeof Store.enviarEjercicioPropuestoNube === 'function') {
        Store.enviarEjercicioPropuestoNube({
          id: newEjId,
          nombre,
          grupoMuscular,
          equipo,
          musculoActivo,
          patronMovimiento,
          seriesSugeridas,
          repsSugeridas,
          notas
        }).catch(() => {});
      }

      // Si veníamos de un constructor, rutina, AMRAP o bloque de entrenamiento, sumarlo automáticamente
      if (newEjId && ctx && ctx.returnToBuilder) {
        draftRutina.ejercicios.push({
          ejercicioId: newEjId,
          nombre,
          seriesObjetivo: seriesSugeridas,
          repsObjetivo: repsSugeridas
        });
        activeModal = { type: 'rutina-builder' };
        showToast(`✓ "${nombre}" creado y sumado a la rutina.`);
        renderModals();
        return;
      }

      if (newEjId && ctx && ctx.mode === 'append-to-rutina' && ctx.rutinaId) {
        const mutator = s => Engine.agregarEjercicioARutina(s, ctx.rutinaId, {
          ejercicioId: newEjId,
          nombre,
          seriesObjetivo: seriesSugeridas,
          repsObjetivo: repsSugeridas
        });
        if (ctx.targetUser) Store.commitForUser(ctx.targetUser, mutator);
        else Store.commit(mutator);
        activeModal = null;
        showToast(`✓ "${nombre}" creado y agregado a la rutina.`);
        render();
        return;
      }

      if (newEjId && ctx && ctx.mode === 'append-to-amrap' && ctx.amrapId) {
        Store.commit(s => Engine.agregarEjercicioABloqueAmrap(s, ctx.amrapId, {
          ejercicioId: newEjId,
          nombre,
          repsObjetivo: repsSugeridas
        }));
        activeModal = null;
        showToast(`✓ "${nombre}" creado y agregado al AMRAP.`);
        render();
        return;
      }

      if (newEjId && ctx && ctx.mode === 'docente-day' && ctx.targetUser) {
        const tUser = ctx.targetUser;
        const resolvedB = targetBloqueAttr || (ctx && ctx.bloque) || 'A';
        Store.commitForUser(tUser, s => {
          let next = Engine.crearEjercicio(s, {
            nombre,
            grupoMuscular,
            equipo,
            musculoActivo,
            patronMovimiento,
            seriesSugeridas,
            repsSugeridas,
            notas
          });
          const createdId = next.lastCreatedEjercicioId || newEjId;
          return Engine.docenteGuardarEjercicioDelDia(next, {
            ejercicioId: createdId,
            bloque: resolvedB,
            seriesObjetivo: seriesSugeridas,
            repsObjetivo: repsSugeridas,
            pesoObjetivo: 0,
            notas
          });
        });
        activeModal = null;
        showToast(`✓ "${nombre}" creado y agregado al día del alumno.`);
        render();
        return;
      }

      if (newEjId && ctx && (ctx.mode === 'estandar-activacion' || ctx.mode === 'estandar-movilidad')) {
        const segStd = ctx.mode === 'estandar-movilidad' ? 'movilidad' : 'activacion';
        Store.commit(s => Engine.agregarAEntradaEstandar(s, segStd, {
          ejercicioId: newEjId,
          nombre,
          seriesObjetivo: seriesSugeridas,
          repsObjetivo: repsSugeridas,
          pesoObjetivo: 0,
          notas
        }));
        activeModal = { type: 'entrada-estandar' };
        showToast(`✓ "${nombre}" creado y guardado en ${segStd === 'movilidad' ? 'Movilidad' : 'Activación'} estándar.`);
        render();
        return;
      }

      const bloqueDestino = targetBloqueAttr || (ctx && ctx.bloque);
      if (newEjId && (bloqueDestino || (ctx && ctx.mode === 'workout'))) {
        const resolvedB = bloqueDestino || (grupoMuscular === 'activacion' ? 'activacion' : (grupoMuscular === 'movilidad' ? 'movilidad' : 'A'));
        const resolvedSeg = resolvedB === 'activacion' ? 'activacion' : (resolvedB === 'movilidad' ? 'movilidad' : 'entrenamiento');
        Store.commit(s => {
          let next = s;
          if (!next.entrenamientoActivoId) {
            next = Engine.iniciarEntrenamiento(next, null);
          }
          return Engine.agregarEjercicioASesion(next, next.entrenamientoActivoId, {
            ejercicioId: newEjId,
            segmento: resolvedSeg,
            bloque: resolvedB,
            seriesObjetivo: seriesSugeridas,
            repsObjetivo: repsSugeridas,
            notas
          });
        });
        activeModal = null;
        activeTab = 'hoy';
        showToast(`✓ "${nombre}" creado y sumado.`);
        render();
        return;
      }

      activeModal = null;
      showToast(`✓ "${nombre}" creado en el catálogo.`);
      render();
    },

    'open-edit-act-mov': el => {
      const tipo = el.getAttribute('data-tipo') || 'movilidad';
      const esSesion = el.getAttribute('data-es-sesion') === '1';
      const movId = el.getAttribute('data-mov-id') || '';
      const ejercicioId = el.getAttribute('data-ejercicio-id') || '';
      const entrenamientoId = el.getAttribute('data-entrenamiento-id') || '';
      const nombre = el.getAttribute('data-nombre') || '';
      const series = el.getAttribute('data-series') || '2';
      const reps = el.getAttribute('data-reps') || '12';
      const pesoKg = el.getAttribute('data-peso') || '0';
      const notas = el.getAttribute('data-notas') || '';
      activeModal = {
        type: 'edit-act-mov',
        tipo,
        esSesion,
        movId,
        ejercicioId,
        entrenamientoId,
        nombre,
        series,
        reps,
        pesoKg,
        notas
      };
      renderModals();
    },

    'submit-edit-act-mov': () => {
      if (!activeModal || activeModal.type !== 'edit-act-mov') return;
      const { tipo, esSesion, movId, ejercicioId, entrenamientoId } = activeModal;
      const series = Math.max(1, parseInt(document.getElementById('edit-am-series')?.value, 10) || 2);
      const reps = (document.getElementById('edit-am-reps')?.value || '').trim() || '12';
      const pesoEl = document.getElementById('edit-am-peso');
      const pesoKg = pesoEl ? Engine.parseDecimal(pesoEl.value, 0) : 0;
      const notas = (document.getElementById('edit-am-notas')?.value || '').trim();

      if (tipo === 'movilidad' && movId && !esSesion) {
        Store.commit(s => Engine.actualizarMovilidad(s, movId, { series, reps, pesoKg, notas }));
      } else {
        const bloque = tipo === 'movilidad' ? 'movilidad' : 'activacion';
        Store.commit(s => {
          let next = Engine.agregarEjercicioASesion(s, entrenamientoId, {
            ejercicioId,
            segmento: bloque,
            bloque,
            seriesObjetivo: series,
            repsObjetivo: reps,
            pesoObjetivo: pesoKg,
            notas
          });
          return Engine.editarEjercicioDeSesion(next, entrenamientoId, ejercicioId, {
            newEjercicioId: ejercicioId,
            seriesObjetivo: series,
            repsObjetivo: reps,
            notas
          });
        });
      }
      activeModal = null;
      showToast(`✓ Actualizado: ${series} series × ${reps} reps.`);
      render();
    },

    'report-wrong-exercise-img': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      if (!ejId || (activeModal && activeModal.imgReported)) return;
      const st = Store.getState();
      const ej = (st.ejercicios || []).find(e => e.id === ejId)
        || (Engine.CATALOGO_EJERCICIOS || []).find(e => e.id === ejId)
        || { id: ejId, nombre: ejId };
      const media = Engine.resolveEjercicioMedia(ej);
      const mensaje = `Imagen incorrecta en ejercicio "${ej.nombre}" (${ej.id}) · archivos: ${media.startImgUrl} / ${media.endImgUrl}`;
      if (typeof Store.enviarFeedback === 'function') {
        Store.enviarFeedback({
          categoria: 'imagen_incorrecta',
          tipo: 'imagen_incorrecta',
          mensaje,
          contexto: `v${APP_VERSION} · ${activeTab} · ${window.innerWidth}x${window.innerHeight}`
        });
      }
      if (activeModal && activeModal.type === 'view-ejercicio') {
        activeModal = { ...activeModal, imgReported: true };
        renderModals();
      }
      showToast(`✓ Aviso enviado: revisaremos la imagen de ${ej.nombre}.`);
    },

    // --- EJECUCIÓN DE ENTRENAMIENTO ---
    'repeat-last-movilidad': () => {
      Store.commit(s => Engine.repetirUltimaMovilidad(s));
      showToast('↻ Movilidad de la última vez copiada a hoy');
      render();
    },

    'save-session-note': el => {
      const id = el.getAttribute('data-entrenamiento-id');
      const nota = (document.getElementById('resumen-nota') || {}).value || '';
      Store.commit(s => ({ ...s, entrenamientos: (s.entrenamientos || []).map(t => t.id === id ? { ...t, notas: nota.trim(), updatedAt: Date.now() } : t), updatedAt: Date.now() }));
      activeModal = null;
      showToast('Sesión guardada en tu historial.');
      render();
    },
    'share-resumen': async el => {
      const texto = el.getAttribute('data-texto') || '';
      try {
        if (navigator.share) { await navigator.share({ title: 'Mi entrenamiento', text: texto }); return; }
        await navigator.clipboard.writeText(texto);
        showToast('Resumen copiado. Pegalo donde quieras.');
      } catch (_) { /* cancelado */ }
    },

    'start-workout': el => {
      const rutinaId = el.getAttribute('data-rutina-id') || null;
      const curState = Store.getState();
      const uKey = Store.user ? Store.user.username : 'anon';
      resetDraftReadinessParaFecha(curState, Engine.todayISO(), uKey, { limpiarComentario: true });
      skipNextSaludCapture = true;
      Store.commit(s => Engine.iniciarEntrenamiento(s, rutinaId));
      activeTab = 'hoy';
      showToast('¡Entrenamiento en marcha!');
      render();
    },

    'finish-workout': el => {
      const id = el.getAttribute('data-entrenamiento-id');
      const seriesHoy = (Store.getState().series || []).filter(x => x.entrenamientoId === id && !x.deleted).length;
      if (!seriesHoy && !window.confirm('No guardaste ninguna serie en esta sesión. ¿Cerrarla igual?')) return;
      Store.commit(s => Engine.finalizarEntrenamiento(s, id));
      editingEjercicios.clear();
      Timer.stop();
      syncWakeLock(false);
      activeModal = { type: 'resumen-sesion', entrenamientoId: id };
      render();
    },

    'view-ejercicio': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      if (activeModal && activeModal.type !== 'view-ejercicio') {
        previousModal = { ...activeModal };
      }
      activeModal = { type: 'view-ejercicio', ejercicioId: ejId, fullSheet: false };
      renderModals();
    },

    'submit-movilidad': () => {
      const selectEl = document.getElementById('mov-catalogo-select');
      const ejercicioId = selectEl?.value || 'ej-mov-puente-gluteo-uni';
      const nombre = document.getElementById('mov-nombre')?.value?.trim() || 'Movilidad';
      const series = parseInt(document.getElementById('mov-series')?.value, 10) || 2;
      const reps = document.getElementById('mov-reps')?.value?.trim() || '15';
      const pesoKg = Engine.parseDecimal(document.getElementById('mov-peso')?.value, 0);
      const notas = document.getElementById('mov-notas')?.value?.trim() || '';

      Store.commit(s => Engine.guardarMovilidad(s, { ejercicioId, nombre, series, reps, pesoKg, notas }));
      activeModal = null;
      showToast(`✓ "${nombre}" añadido al segmento Movilidad de hoy`);
      render();
    },

    'delete-movilidad': el => {
      const movId = el.getAttribute('data-mov-id');
      Store.commit(s => Engine.borrarMovilidad(s, movId));
      showToast('Ejercicio de movilidad eliminado');
      render();
    },

    'delete-activacion': el => {
      const actId = el.getAttribute('data-act-id');
      if (!actId) return;
      Store.commit(s => Engine.quitarActivacion(s, actId));
      showToast('Ejercicio quitado de activación.');
      render();
    },

    // --- ACCIONES DE BLOQUES AMRAP (RUTINA DEL DÍA CON VARIOS EJERCICIOS) ---
    'open-amrap-builder': () => {
      activeModal = { type: 'amrap-builder' };
      renderModals();
    },

    'add-ej-to-draft-amrap': () => {
      const sel = document.getElementById('amrap-add-ej-select');
      const repsInput = document.getElementById('amrap-add-ej-reps');
      const nomInput = document.getElementById('amrap-nombre');
      const trabInput = document.getElementById('amrap-trabajo-seg');
      const descInput = document.getElementById('amrap-descanso-seg');
      const rondInput = document.getElementById('amrap-rondas');

      if (nomInput) draftAmrap.nombre = nomInput.value;
      if (trabInput) draftAmrap.tiempoTrabajoSeg = Number(trabInput.value) || 40;
      if (descInput) draftAmrap.tiempoDescansoSeg = Number(descInput.value) || 20;
      if (rondInput) draftAmrap.rondasObjetivo = Number(rondInput.value) || 4;

      const ejId = sel?.value;
      if (!ejId) return;
      const st = Store.getState();
      const ej = (st.ejercicios || []).find(e => e.id === ejId)
        || Engine.CATALOGO_EJERCICIOS.find(e => e.id === ejId);

      draftAmrap.ejercicios.push({
        ejercicioId: ejId,
        nombre: ej ? ej.nombre : ejId,
        repsObjetivo: repsInput?.value?.trim() || '12 reps'
      });
      renderModals();
    },

    'remove-draft-amrap-ej': el => {
      const idx = Number(el.getAttribute('data-index'));
      draftAmrap.ejercicios = draftAmrap.ejercicios.filter((_, i) => i !== idx);
      renderModals();
    },

    'save-amrap-block': () => {
      const nombre = document.getElementById('amrap-nombre')?.value?.trim() || 'Rutina AMRAP del Día';
      const tiempoTrabajoSeg = Number(document.getElementById('amrap-trabajo-seg')?.value) || 40;
      const tiempoDescansoSeg = Number(document.getElementById('amrap-descanso-seg')?.value) || 20;
      const rondasObjetivo = Number(document.getElementById('amrap-rondas')?.value) || 4;

      Store.commit(s => {
        let next = s;
        if (!next.entrenamientoActivoId) {
          next = Engine.iniciarEntrenamiento(next, null);
        }
        return Engine.agregarBloqueAmrap(next, {
          nombre,
          tiempoTrabajoSeg,
          tiempoDescansoSeg,
          rondasObjetivo,
          ejercicios: draftAmrap.ejercicios.map(ae => ({
            ...ae,
            tiempoTrabajoSeg,
            tiempoDescansoSeg
          }))
        });
      });

      activeModal = null;
      activeTab = 'hoy';
      showToast(`✓ Rutina AMRAP "${nombre}" agregada al día (${tiempoTrabajoSeg}s trabajo / ${tiempoDescansoSeg}s descanso)`);
      render();
    },

    'complete-amrap-round': el => {
      const amrapId = el.getAttribute('data-amrap-id');
      Store.commit(s => Engine.registrarRondaAmrap(s, amrapId));
      showToast('✓ ¡Ronda de AMRAP registrada!');
      render();
    },

    'submit-edit-sesion-ej': () => {
      const trId = document.getElementById('edit-sesion-tr-id')?.value;
      const oldEjId = document.getElementById('edit-sesion-old-ej-id')?.value;
      const newEjId = document.getElementById('edit-sesion-new-ej-id')?.value || oldEjId;
      const seriesObjetivo = Number(document.getElementById('edit-sesion-series')?.value) || 3;
      const repsObjetivo = document.getElementById('edit-sesion-reps')?.value?.trim() || '8-10';
      const notas = document.getElementById('edit-sesion-notas')?.value?.trim() || '';

      Store.commit(s =>
        Engine.editarEjercicioDeSesion(s, trId, oldEjId, {
          newEjercicioId: newEjId,
          seriesObjetivo,
          repsObjetivo,
          notas
        })
      );
      activeModal = null;
      showToast('✓ Ejercicio actualizado en tu rutina de hoy.');
      render();
    },

    'delete-sesion-ej': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      const trId = el.getAttribute('data-entrenamiento-id');
      if (!ejId) return;

      Store.commit(s => Engine.quitarEjercicioDeSesion(s, trId, ejId));
      editingEjercicios.delete(ejId);
      if (activeModal && activeModal.type === 'edit-sesion-ej') {
        activeModal = null;
      }
      showToast('Ejercicio quitado de tu rutina de hoy.', {
        action: 'Deshacer',
        fn: () => {
          Store.commit(s => Engine.agregarEjercicioASesion(s, trId, { ejercicioId: ejId, segmento: 'entrenamiento' }));
          render();
        }
      });
      render();
    },

    // --- SUGERENCIAS (CON VOZ, CAPTURAS Y NUBE SUPABASE) ---
    'open-sugerencias-modal': () => {
      activeModal = { type: 'sugerencias' };
      renderModals();
      if (typeof Store.sincronizarSugerenciasNube === 'function') {
        Store.sincronizarSugerenciasNube().catch(() => {});
      }
    },

    // --- PERFIL Y APARIENCIA ---
    'open-apariencia-modal': () => {
      activeModal = { type: 'apariencia' };
      renderModals();
    },

    'open-share-app-modal': () => {
      activeModal = { type: 'share-app' };
      renderModals();
    },

    'open-legales-modal': () => {
      activeModal = { type: 'legales' };
      renderModals();
    },

    'open-change-pin-modal': () => {
      activeModal = { type: 'change-pin' };
      renderModals();
    },

    'submit-change-pin': async () => {
      const actual = document.getElementById('pin-actual')?.value || '';
      const nuevo = document.getElementById('pin-nuevo')?.value || '';
      const confirm = document.getElementById('pin-confirm')?.value || '';
      if (nuevo !== confirm) {
        showToast('Las contraseñas nuevas no coinciden.');
        return;
      }
      const res = await Store.changePassword(actual, nuevo);
      if (res.ok) {
        activeModal = null;
        renderModals();
        showToast('✓ Contraseña actualizada de forma segura.');
      } else {
        showToast(res.error || 'No se pudo actualizar la contraseña.');
      }
    },

    'set-sugerencia-cat': el => {
      const cat = el.getAttribute('data-cat');
      if (cat) {
        const curTextarea = document.getElementById('sug-mensaje');
        if (curTextarea) draftSugerenciaTexto = curTextarea.value;
        draftSugerenciaCategoria = cat;
        renderModals();
      }
    },

    'copy-app-link': el => {
      const url = el.getAttribute('data-url') || 'https://mi-gimnasio-eight.vercel.app';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(() => {
          showToast('✓ Enlace copiado');
        }).catch(() => showToast('Copiá este enlace: ' + url));
      } else {
        showToast('Copiá este enlace: ' + url);
      }
    },

    'native-share-app': el => {
      const url = el.getAttribute('data-url') || 'https://mi-gimnasio-eight.vercel.app';
      const texto = 'Probá Mi Gimnasio para registrar tus rutinas y progresos (funciona 100% offline). Abrilo en Safari o Chrome y agregalo a tu pantalla de inicio:';
      if (navigator.share) {
        navigator.share({ title: 'Mi Gimnasio — Fitness MiniApp', text: texto, url }).catch(() => {});
      } else if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(`${texto} ${url}`).then(() => {
          showToast('✓ Mensaje con enlace copiado para enviar');
        }).catch(() => showToast('Enlace: ' + url));
      } else {
        showToast('Enlace: ' + url);
      }
    },

    'open-perfil-modal': () => {
      activeModal = { type: 'perfil' };
      renderModals();
    },

    'remove-avatar-draft': () => {
      if (!activeModal || activeModal.type !== 'perfil') return;
      const nombreEl = document.getElementById('perfil-nombre');
      activeModal = { ...activeModal, avatar: '', nombre: nombreEl ? nombreEl.value : activeModal.nombre };
      renderModals();
    },

    'submit-perfil': () => {
      if (!activeModal || activeModal.type !== 'perfil') return;
      const nombreEl = document.getElementById('perfil-nombre');
      const res = Store.updateDisplayName(nombreEl ? nombreEl.value : '');
      if (!res.ok) {
        showToast(res.error);
        return;
      }
      if (activeModal.avatar !== undefined) {
        const avatar = activeModal.avatar;
        Store.commit(state => Engine.actualizarPerfilVisual(state, { avatar }));
      }
      activeModal = null;
      render();
      showToast('Perfil actualizado');
    },

    'set-aesthetic-bgcolor': el => {
      const color = el.getAttribute('data-color') || '';
      const key = getEffectiveTheme() === 'light' ? 'bgColorLight' : 'bgColorDark';
      Store.setAestheticPreference({ [key]: color });
    },

    'remove-bg-photo': () => {
      Store.setBackgroundPhoto('');
      Store.setAestheticPreference({ bgPattern: 'none' });
    },

    'dictar-sugerencia': () => {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRec) {
        const textarea = document.getElementById('sug-mensaje');
        if (textarea) textarea.focus();
        showToast('Tu navegador no soporta dictado directo: tocá el micrófono del teclado de tu teléfono.');
        return;
      }

      if (isDictatingSugerencia && activeSpeechRecognition) {
        try {
          activeSpeechRecognition.abort();
          activeSpeechRecognition.stop();
        } catch (_) {}
        isDictatingSugerencia = false;
        activeSpeechRecognition = null;
        renderModals();
        return;
      }

      const rec = new SpeechRec();
      rec.lang = 'es-AR';
      rec.continuous = true;
      rec.interimResults = true;
      activeSpeechRecognition = rec;
      isDictatingSugerencia = true;

      const curTextarea = document.getElementById('sug-mensaje');
      const baseText = curTextarea ? curTextarea.value.trim() : draftSugerenciaTexto.trim();
      draftSugerenciaTexto = baseText;
      renderModals();

      rec.onresult = ev => {
        let transcript = '';
        for (let i = 0; i < ev.results.length; i++) {
          transcript += ev.results[i][0].transcript + ' ';
        }
        const cleaned = transcript.trim();
        if (cleaned) {
          draftSugerenciaTexto = (baseText ? baseText + ' ' : '') + cleaned;
          const ta = document.getElementById('sug-mensaje');
          if (ta) {
            ta.value = draftSugerenciaTexto;
            ta.scrollTop = ta.scrollHeight;
          }
        }
      };

      rec.onerror = () => {
        try { rec.abort(); } catch (_) {}
        isDictatingSugerencia = false;
        activeSpeechRecognition = null;
        renderModals();
      };

      rec.onend = () => {
        try { rec.abort(); } catch (_) {}
        isDictatingSugerencia = false;
        activeSpeechRecognition = null;
        renderModals();
        const ta = document.getElementById('sug-mensaje');
        if (ta) ta.focus();
      };

      try {
        rec.start();
      } catch (_) {
        isDictatingSugerencia = false;
        activeSpeechRecognition = null;
        renderModals();
      }
    },

    'remove-draft-sug-captura': el => {
      const curTextarea = document.getElementById('sug-mensaje');
      if (curTextarea) draftSugerenciaTexto = curTextarea.value;
      const idx = Number(el.getAttribute('data-index'));
      draftSugerenciaCapturas = draftSugerenciaCapturas.filter((_, i) => i !== idx);
      renderModals();
    },

    'toggle-photo-options': () => {
      const curTextarea = document.getElementById('sug-mensaje');
      if (curTextarea) draftSugerenciaTexto = curTextarea.value;
      showPhotoOptions = !showPhotoOptions;
      renderModals();
    },

    'paste-clipboard-image': async () => {
      const curTextarea = document.getElementById('sug-mensaje');
      if (curTextarea) draftSugerenciaTexto = curTextarea.value;

      if (!navigator.clipboard || !navigator.clipboard.read) {
        showToast('Para pegar capturas, mantené presionado el cuadro de texto y elegí Pegar.');
        return;
      }
      try {
        const items = await navigator.clipboard.read();
        let pasted = false;
        for (const item of items) {
          for (const type of item.types) {
            if (type.startsWith('image/')) {
              const blob = await item.getType(type);
              await procesarYGuardarCaptura(blob);
              pasted = true;
              break;
            }
          }
          if (pasted) break;
        }
        if (pasted) {
          showPhotoOptions = false;
          showToast('✓ Captura pegada desde el portapapeles');
          renderModals();
        } else {
          showToast('No se encontró ninguna imagen en el portapapeles.', { isError: true });
        }
      } catch (err) {
        console.warn('Error leyendo portapapeles:', err);
        showToast('Mantené presionado el cuadro de texto para pegar tu imagen.');
      }
    },

    'submit-sugerencia': () => {
      if (activeSpeechRecognition) {
        try { activeSpeechRecognition.abort(); } catch (_) {}
        try { activeSpeechRecognition.stop(); } catch (_) {}
        activeSpeechRecognition = null;
        isDictatingSugerencia = false;
      }
      const mensaje = document.getElementById('sug-mensaje')?.value?.trim() || draftSugerenciaTexto.trim();
      if (!mensaje && draftSugerenciaCapturas.length === 0) {
        showToast('Escribí o dictá tu sugerencia antes de enviar.');
        return;
      }

      const capturasCopy = [...draftSugerenciaCapturas];
      const contexto = `v${APP_VERSION} · ${activeTab} · ${window.innerWidth}x${window.innerHeight}`;
      const res = Store.enviarFeedback({
        mensaje: mensaje || '(Captura adjunta)',
        categoria: draftSugerenciaCategoria || 'idea',
        contexto,
        capturas: capturasCopy
      });
      draftSugerenciaTexto = '';
      draftSugerenciaCapturas = [];
      draftSugerenciaCategoria = 'idea';
      showPhotoOptions = false;

      activeModal = null;
      renderModals();
      showToast(res.deduplicated
        ? '✓ Ya recibimos esa misma sugerencia hoy.'
        : '✓ ¡Sugerencia enviada y sincronizada!');
    },

    'open-admin-ejercicios-modal': () => {
      if (!Store.user || !Store.user.isAdmin) return;
      activeModal = { type: 'admin-ejercicios' };
      adminEjPropuestosLoaded = false;
      renderModals();
      if (typeof Store.obtenerEjerciciosPropuestosAdmin === 'function') {
        Store.obtenerEjerciciosPropuestosAdmin().then(list => {
          adminEjPropuestos = list || [];
          adminEjPropuestosLoaded = true;
          if (activeModal && activeModal.type === 'admin-ejercicios') renderModals();
        }).catch(() => {
          adminEjPropuestosLoaded = true;
          if (activeModal && activeModal.type === 'admin-ejercicios') renderModals();
        });
      }
    },

    'admin-set-ej-prop-estado': el => {
      if (!Store.user || !Store.user.isAdmin) return;
      const propId = el.getAttribute('data-id');
      const estado = el.getAttribute('data-estado');
      if (!propId || !estado) return;
      adminEjPropuestos = estado === 'descartado'
        ? adminEjPropuestos.filter(p => p.id !== propId)
        : adminEjPropuestos.map(p => p.id === propId ? { ...p, estado } : p);
      renderModals();
      if (typeof Store.actualizarEstadoEjercicioPropuestoAdmin === 'function') {
        Store.actualizarEstadoEjercicioPropuestoAdmin(propId, estado).catch(() => {});
      }
      showToast(estado === 'descartado' ? 'Propuesta descartada' : `Estado actualizado: ${estado.replace('_', ' ')}`);
    },

    'pick-similar-ej': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      if (!ejId) return;
      const ctx = activeModal && activeModal.returnContext;
      const st = Store.getState();
      const ejObj = Engine.getCatalogoVisible(st.ejercicios || []).find(e => e.id === ejId);
      if (!ejObj) return;
      if (ctx && ctx.mode === 'rutina-builder') {
        draftRutina.ejercicios.push({ ejercicioId: ejObj.id, nombre: ejObj.nombre, seriesObjetivo: 3, repsObjetivo: '8-12' });
        activeModal = { type: 'rutina-builder' };
        renderModals();
        showToast(`✓ "${ejObj.nombre}" sumado a la rutina`);
        return;
      }
      const targetBloque = (activeModal && activeModal.targetBloque)
        || (ctx && ctx.bloque)
        || (ejObj.grupoMuscular === 'activacion' ? 'activacion' : (ejObj.grupoMuscular === 'movilidad' ? 'movilidad' : 'A'));
      const targetSeg = targetBloque === 'activacion' ? 'activacion' : (targetBloque === 'movilidad' ? 'movilidad' : 'entrenamiento');
      Store.commit(s => {
        let next = s.entrenamientoActivoId ? s : Engine.iniciarEntrenamiento(s, null);
        return Engine.agregarEjercicioASesion(next, next.entrenamientoActivoId, {
          ejercicioId: ejObj.id,
          segmento: targetSeg,
          bloque: targetBloque,
          seriesObjetivo: ejObj.seriesSugeridas || 3,
          repsObjetivo: ejObj.repsSugeridas || '8-12',
          notas: ejObj.notas || ''
        });
      });
      activeModal = null;
      activeTab = 'hoy';
      showToast(`✓ "${ejObj.nombre}" existente sumado.`);
      render();
    },

    'checkin-gym-hoy': el => {
      const rutinaId = (el && el.getAttribute('data-rutina-id')) || null;
      const curState = Store.getState();
      const hoyISO = Engine.todayISO();
      const uKey = Store.user ? Store.user.username : 'anon';
      resetDraftReadinessParaFecha(curState, hoyISO, uKey, { limpiarComentario: true });
      skipNextSaludCapture = true;
      const yaTieneSaludHoy = (curState && curState.readinessLogs || []).some(r => r.fecha === hoyISO && !r.deleted);
      Store.commit(state => Engine.registrarCheckinGym(state, {
        rutinaId,
        pasoInicial: yaTieneSaludHoy ? 'rutina' : 'psicofisico'
      }));
      activeTab = 'hoy';
      showToast(yaTieneSaludHoy
        ? '¡Sesión iniciada! Tu estado de Salud de hoy ya estaba cargado.'
        : 'Sesión iniciada. Completá tu estado psicofísico.');
      render();
    },

    'set-workout-step': el => {
      const step = el.getAttribute('data-step');
      if (!step) return;
      const curState = Store.getState();
      const curEnt = Engine.getEntrenamientoActivo(curState);
      if (curEnt && curEnt.modulosConfig && curEnt.modulosConfig.pasoActual === 'psicofisico') {
        captureSaludDraftsFromDOM();
      }
      Store.commit(state => {
        const ent = Engine.getEntrenamientoActivo(state);
        if (!ent) return state;
        return Engine.setConfigBloqueSesion(state, ent.id, { pasoActual: step });
      });
      render();
      try {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } catch (_) {}
    },

    'set-psico-chip': el => {
      captureSaludDraftsFromDOM();
      const field = el.getAttribute('data-field');
      const value = el.getAttribute('data-value');
      if (!field || value === null) return;
      draftReadiness[field] = value;
      if (field === 'estadoGeneral') {
        draftReadiness.energia = value === 'Bien' ? '5' : (value === 'Normal' ? '4' : '2');
      }
      render();
    },

    'submit-step-psicofisico': () => {
      captureSaludDraftsFromDOM();
      const estGen = draftReadiness.estadoGeneral || 'Bien';
      const energiaNum = Number(draftReadiness.energia) || 4;
      const estresNum = Number(draftReadiness.estres) || 1;
      const suenoNum = Number(draftReadiness.sueno) || 5;
      const alimNum = Number(draftReadiness.alimentacion) || 4;

      Store.commit(state => {
        let next = Engine.registrarReadiness(state, {
          fecha: Engine.todayISO(),
          estadoGeneral: estGen,
          energia: energiaNum,
          estres: estresNum,
          sueno: suenoNum,
          alimentacion: alimNum,
          dolorArticular: Boolean(draftReadiness.zonaDolor),
          zonaDolor: draftReadiness.zonaDolor || '',
          observacionAlumno: (draftReadiness.observacionAlumno || '').trim()
        });
        const ent = Engine.getEntrenamientoActivo(next);
        if (ent) {
          next = Engine.setConfigBloqueSesion(next, ent.id, { pasoActual: 'rutina' });
        }
        return next;
      });
      showToast('Estado guardado. Elegí tu rutina de hoy.');
      render();
    },

    'set-module-active': el => {
      const mod = el.getAttribute('data-module');
      const active = el.getAttribute('data-active') === '1';
      if (mod !== 'activacion' && mod !== 'movilidad') return;
      Store.commit(state => {
        const ent = Engine.getEntrenamientoActivo(state);
        if (!ent) return state;
        const key = mod === 'activacion' ? 'activacionActiva' : 'movilidadActiva';
        return Engine.setConfigBloqueSesion(state, ent.id, { [key]: active });
      });
      render();
    },

    'toggle-act-mov-done': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      const entId = el.getAttribute('data-entrenamiento-id');
      const movId = el.getAttribute('data-mov-id');
      if (movId) {
        Store.commit(state => {
          const mv = (state.movilidad || []).map(x => x.id === movId ? { ...x, completado: !x.completado, updatedAt: Date.now() } : x);
          return { ...state, movilidad: mv, movilidadSesion: mv, updatedAt: Date.now() };
        });
        render();
        return;
      }
      if (!ejId) return;
      Store.commit(state => Engine.toggleEjercicioActivacionOMovilidad(state, entId, ejId));
      render();
    },

    'set-bloque-modalidad': el => {
      const bloque = el.getAttribute('data-bloque');
      const modalidad = el.getAttribute('data-modalidad');
      if (!['A', 'B'].includes(bloque) || !['vertical', 'horizontal'].includes(modalidad)) return;
      Store.commit(state => {
        const ent = Engine.getEntrenamientoActivo(state);
        if (!ent) return state;
        return Engine.setConfigBloqueSesion(state, ent.id, { [bloque]: { modalidad } });
      });
      showToast(modalidad === 'vertical'
        ? `Bloque ${bloque}: Modulación Vertical (Circuito)`
        : `Bloque ${bloque}: Modulación Horizontal (Tradicional)`);
      render();
    },

    'set-bloque-rondas': el => {
      const bloque = el.getAttribute('data-bloque');
      const rondas = Number(el.getAttribute('data-rondas')) || 3;
      if (!['A', 'B'].includes(bloque)) return;
      Store.commit(state => {
        const ent = Engine.getEntrenamientoActivo(state);
        if (!ent) return state;
        return Engine.setConfigBloqueSesion(state, ent.id, { [bloque]: { rondasObjetivo: rondas } });
      });
      render();
    },

    'move-ej-bloque': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      const entId = el.getAttribute('data-entrenamiento-id');
      const targetBloque = el.getAttribute('data-target-bloque');
      if (!ejId || !entId || !targetBloque) return;
      Store.commit(state => Engine.moverEjercicioDeBloque(state, entId, ejId, targetBloque));
      showToast(`✓ Ejercicio movido a Bloque ${targetBloque}`);
      render();
    },

    'move-act-mov': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      const entId = el.getAttribute('data-entrenamiento-id');
      const movId = el.getAttribute('data-mov-id') || '';
      const hacia = el.getAttribute('data-hacia');
      const series = Number(el.getAttribute('data-series')) || 2;
      const reps = el.getAttribute('data-reps') || '12';
      const pesoKg = Engine.parseDecimal(el.getAttribute('data-peso'), 0);
      const notas = el.getAttribute('data-notas') || '';
      const completado = el.getAttribute('data-completado') === '1';
      if (!ejId || !entId || (hacia !== 'activacion' && hacia !== 'movilidad')) return;
      Store.commit(state => Engine.moverEntreActivacionYMovilidad(state, entId, {
        ejercicioId: ejId,
        movId,
        hacia,
        series,
        reps,
        pesoKg,
        notas,
        completado
      }));
      showToast(hacia === 'activacion' ? '✓ Movido a Activación' : '✓ Movido a Movilidad');
      render();
    },

    'quick-add-to-bloque': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      const bloque = el.getAttribute('data-bloque') || 'cierre';
      const st = Store.getState();
      const ejObj = (st.ejercicios || []).find(e => e.id === ejId)
        || (Engine.CATALOGO_EJERCICIOS || []).find(e => e.id === ejId);
      if (!ejObj) return;
      Store.commit(s => {
        const ent = Engine.getEntrenamientoActivo(s);
        if (!ent) return s;
        return Engine.agregarEjercicioASesion(s, ent.id, {
          ejercicioId: ejObj.id,
          segmento: 'entrenamiento',
          bloque,
          seriesObjetivo: ejObj.seriesSugeridas || 3,
          repsObjetivo: ejObj.repsSugeridas || '10-12',
          notas: ejObj.notas || ''
        });
      });
      showToast(`✓ "${ejObj.nombre}" sumado.`);
      render();
    },

    'save-serie-vertical': el => {
      const bloque = el.getAttribute('data-bloque') || 'A';
      const ejId = el.getAttribute('data-ejercicio-id');
      const entId = el.getAttribute('data-entrenamiento-id');
      const pesoEl = document.getElementById(`vert-peso-${bloque}-${ejId}`);
      const repsEl = document.getElementById(`vert-reps-${bloque}-${ejId}`);
      const rpeEl = document.getElementById(`vert-rpe-${bloque}-${ejId}`);
      const pesoKg = pesoEl ? Engine.parseDecimal(pesoEl.value, 0) : 0;
      const reps = repsEl ? parseInt(repsEl.value, 10) || 0 : 0;
      const rpe = rpeEl && rpeEl.value ? parseFloat(rpeEl.value) : null;
      if (reps <= 0) {
        showToast('Indicá al menos 1 repetición');
        if (repsEl) repsEl.focus();
        return;
      }
      Store.commit(state => {
        const previas = (state.series || []).filter(
          s => s.entrenamientoId === entId && s.ejercicioId === ejId && !s.deleted
        );
        return Engine.guardarSerie(state, {
          entrenamientoId: entId,
          ejercicioId: ejId,
          numeroSerie: previas.length + 1,
          tipo: 'efectiva',
          pesoKg,
          reps,
          rpe
        });
      });
      if (navigator.vibrate) {
        try { navigator.vibrate([45]); } catch (_) {}
      }
      showToast(`✓ Serie registrada (${pesoKg} kg × ${reps} reps${rpe ? ` · RPE ${rpe}` : ''})`);
      render();
    },

    'complete-vuelta-vertical': el => {
      const bloque = el.getAttribute('data-bloque') || 'A';
      const entId = el.getAttribute('data-entrenamiento-id');
      const prefix = `vert-reps-${bloque}-`;
      const repsInputs = Array.from(document.querySelectorAll(`input[id^="${prefix}"]`));
      const registros = repsInputs.map(rInput => {
        const ejId = rInput.id.slice(prefix.length);
        const pInput = document.getElementById(`vert-peso-${bloque}-${ejId}`);
        const rpeInput = document.getElementById(`vert-rpe-${bloque}-${ejId}`);
        return {
          ejercicioId: ejId,
          pesoKg: pInput ? Engine.parseDecimal(pInput.value, 0) : 0,
          reps: parseInt(rInput.value, 10) || 0,
          rpe: rpeInput && rpeInput.value ? Engine.parseDecimal(rpeInput.value, null) : null,
          tipo: 'efectiva'
        };
      }).filter(r => r.reps > 0 || r.pesoKg > 0);

      if (registros.length === 0) {
        showToast('Cargá al menos 1 repetición en los ejercicios del bloque');
        return;
      }

      Store.commit(state => Engine.completarVueltaVerticalBloque(state, entId, bloque, registros));
      if (navigator.vibrate) {
        try { navigator.vibrate([60, 40, 60]); } catch (_) {}
      }
      showToast(`Vuelta del Bloque ${bloque} guardada (${registros.length} series)`);
      render();
    },

    // --- GUARDAR SERIES JUNTAS (KG, REPES, SERIES Y RPE) ---
    'save-ejercicio-completo': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      const entId = el.getAttribute('data-entrenamiento-id');
      const pesoEl = document.getElementById(`bulk-peso-${ejId}`);
      const repsEl = document.getElementById(`bulk-reps-${ejId}`);
      const seriesEl = document.getElementById(`bulk-series-${ejId}`);
      const rpeEl = document.getElementById(`bulk-rpe-${ejId}`);

      const pesoKg = pesoEl ? Engine.parseDecimal(pesoEl.value, 0) : 0;
      const reps = repsEl ? parseInt(repsEl.value, 10) || 0 : 0;
      const seriesCant = seriesEl ? parseInt(seriesEl.value, 10) || 3 : 3;
      const rpe = rpeEl && rpeEl.value ? parseFloat(rpeEl.value) : null;

      if (reps <= 0) {
        showToast('Indicá al menos 1 repetición');
        if (repsEl) repsEl.focus();
        return;
      }

      Store.commit(state => {
        const seriesPrevias = (state.series || []).filter(
          s => s.entrenamientoId === entId && s.ejercicioId === ejId && !s.deleted
        );
        let curState = state;
        if (seriesPrevias.length > 0) {
          curState = Engine.borrarMultiplesSeries(state, seriesPrevias.map(s => s.id));
        }
        return Engine.guardarMultiplesSeries(curState, {
          entrenamientoId: entId,
          ejercicioId: ejId,
          cantidadSeries: seriesCant,
          pesoKg,
          reps,
          rpe,
          tipo: 'efectiva'
        });
      });

      editingEjercicios.delete(ejId);
      if (navigator.vibrate) {
        try { navigator.vibrate([60, 30, 60]); } catch (_) {}
      }
      showToast(`✓ ${seriesCant} series guardadas (${pesoKg} kg × ${reps} reps${rpe ? ` · RPE ${rpe}` : ''})`);
      render();
    },

    'edit-saved-exercise': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      if (ejId) {
        editingEjercicios.add(ejId);
        render();
      }
    },

    'delete-all-series-ej': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      const entId = el.getAttribute('data-entrenamiento-id');
      Store.commit(state => {
        const seriesDelEj = (state.series || []).filter(
          s => s.entrenamientoId === entId && s.ejercicioId === ejId && !s.deleted
        );
        if (!seriesDelEj.length) return state;
        return Engine.borrarMultiplesSeries(state, seriesDelEj.map(s => s.id));
      });
      editingEjercicios.delete(ejId);
      showToast('Series eliminadas');
      render();
    },

    // --- HISTÓRICO Y BUSCADOR DE EJERCICIOS / CLASES ---
    'set-historico-modo': el => {
      const modo = el.getAttribute('data-modo');
      if (modo === 'clases' || modo === 'ejercicios' || modo === 'evolucion') {
        historicoModo = modo;
        render();
      }
    },

    'set-evolucion-periodo': el => {
      const d = Number(el.getAttribute('data-dias'));
      if (Number.isFinite(d)) {
        evolucionPeriodoDias = d;
        render();
      }
    },

    'set-evolucion-metric': el => {
      const m = el.getAttribute('data-metric');
      if (['1rm', 'peso', 'volumen'].includes(m)) {
        evolucionMetric = m;
        render();
      }
    },

    'set-evolucion-matiz': el => {
      const mz = el.getAttribute('data-matiz');
      if (mz === 'rpe' || mz === 'reps') {
        evolucionMatiz = mz;
        render();
      }
    },

    'open-detalle-clase': el => {
      const entrenamientoId = el.getAttribute('data-entrenamiento-id');
      if (!entrenamientoId) return;
      const tUser = isDocenteView() ? selectedAlumnoUsername : null;
      activeModal = { type: 'detalle-clase', entrenamientoId, targetUsername: tUser };
      renderModals();
    },

    'open-detalle-ej-sesion': el => {
      const ejercicioId = el.getAttribute('data-ejercicio-id');
      const fecha = el.getAttribute('data-fecha');
      if (!ejercicioId || !fecha) return;
      const tUser = isDocenteView() ? selectedAlumnoUsername : null;
      activeModal = { type: 'detalle-ej-sesion', ejercicioId, fecha, targetUsername: tUser };
      renderModals();
    },

    'open-detalle-ej-historico': el => {
      const ejercicioId = el.getAttribute('data-ejercicio-id');
      if (!ejercicioId) return;
      const tUser = isDocenteView() ? selectedAlumnoUsername : null;
      activeModal = { type: 'detalle-ej-historico', ejercicioId, targetUsername: tUser };
      renderModals();
    },

    'jump-evolucion-ej': el => {
      const ejercicioId = el.getAttribute('data-ejercicio-id');
      if (!ejercicioId) return;
      activeModal = null;
      previousModal = null;
      evolucionEjercicioId = ejercicioId;
      evolucionEjFiltro = '';
      if (isDocenteView()) {
        docenteSubTab = 'evolutivo';
      } else {
        historicoModo = 'evolucion';
      }
      render();
    },

    'toggle-edit-salud-hoy': () => {
      isEditingSaludHoy = !isEditingSaludHoy;
      isSaludFormOpen = isEditingSaludHoy;
      render();
    },

    'toggle-salud-form': () => {
      const next = !(isSaludFormOpen || isEditingSaludHoy);
      isSaludFormOpen = next;
      isEditingSaludHoy = next;
      render();
    },

    'set-rutinas-subtab': el => {
      const subtab = el.getAttribute('data-subtab');
      if (subtab === 'rutinas' || subtab === 'catalogo') {
        rutinasSubTab = subtab;
        render();
      }
    },

    'toggle-salud-logs': () => {
      captureSaludDraftsFromDOM();
      isSaludLogsOpen = !isSaludLogsOpen;
      if (isSaludLogsOpen) {
        isPerfilOpen = false;
        isSaludFotosOpen = false;
      }
      render();
    },

    'toggle-salud-fotos': () => {
      captureSaludDraftsFromDOM();
      isSaludFotosOpen = !isSaludFotosOpen;
      if (isSaludFotosOpen) {
        isPerfilOpen = false;
        isSaludLogsOpen = false;
      }
      render();
    },

    'view-local-photo': el => {
      const fotoId = el.getAttribute('data-foto-id');
      if (!fotoId) return;
      activeModal = { type: 'view-local-photo', fotoId };
      renderModals();
    },

    'delete-local-photo': el => {
      const fotoId = el.getAttribute('data-foto-id');
      if (!fotoId) return;
      Store.commit(s => Engine.borrarFoto(s, fotoId));
      if (activeModal && activeModal.type === 'view-local-photo' && activeModal.fotoId === fotoId) {
        activeModal = null;
      }
      showToast('Foto privada eliminada de este dispositivo.', {
        action: 'Deshacer',
        fn: () => {
          Store.commit(s => Engine.restaurarFoto(s, fotoId));
          render();
        }
      });
      render();
    },

    'search-historial': el => {
      historialBusqueda = (el.value || '').trim();
      render();
      const input = document.getElementById('historial-search-input');
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    },

    'clear-historial-search': () => {
      historialBusqueda = '';
      render();
    },

    'toggle-expand-historial-ej': el => {
      const ejId = el.getAttribute('data-ejercicio-id');
      if (!ejId) return;
      expandedHistorialEjIds.has(ejId)
        ? expandedHistorialEjIds.delete(ejId)
        : expandedHistorialEjIds.add(ejId);
      render();
    },

    // --- SALUD PSICOFÍSICA, PERFIL DE DÍAS/HORARIOS Y OBSERVACIONES (AISLADOS) ---
    'set-readiness-date': el => {
      captureSaludDraftsFromDOM();
      const date = el.getAttribute('data-date');
      if (!date) return;
      const state = Store.getState();
      const uKey = Store.user ? Store.user.username : 'anon';
      resetDraftReadinessParaFecha(state, date, uKey);
      isSaludFormOpen = true;
      isEditingSaludHoy = true;
      skipNextSaludCapture = true;
      render();
      try {
        const sc = document.getElementById('salud-scroll-root');
        if (sc) sc.scrollTo({ top: 0, behavior: 'smooth' });
      } catch (_) {}
    },

    'change-readiness-date': el => {
      captureSaludDraftsFromDOM();
      const date = el.value;
      if (!date) return;
      const state = Store.getState();
      const uKey = Store.user ? Store.user.username : 'anon';
      resetDraftReadinessParaFecha(state, date, uKey);
      isSaludFormOpen = true;
      isEditingSaludHoy = true;
      skipNextSaludCapture = true;
      render();
      try {
        const sc = document.getElementById('salud-scroll-root');
        if (sc) sc.scrollTo({ top: 0, behavior: 'smooth' });
      } catch (_) {}
    },

    'pick-salud-estado': el => {
      captureSaludDraftsFromDOM();
      const estado = el.getAttribute('data-estado');
      const energia = el.getAttribute('data-energia');
      const estres = el.getAttribute('data-estres');
      const sueno = el.getAttribute('data-sueno');

      draftReadiness.estadoGeneral = estado;
      if (energia) draftReadiness.energia = energia;
      if (estres) draftReadiness.estres = estres;
      if (sueno) draftReadiness.sueno = sueno;
      render();
    },

    'set-salud-metric': el => {
      captureSaludDraftsFromDOM();
      const metric = el.getAttribute('data-metric');
      const val = el.getAttribute('data-val');
      if (metric && val) {
        draftReadiness[metric] = val;
        render();
      }
    },

    'submit-readiness': () => {
      captureSaludDraftsFromDOM();
      const fecha = draftReadiness.fecha || Engine.todayISO();

      Store.commit(s =>
        Engine.registrarReadiness(s, {
          fecha,
          estadoGeneral: draftReadiness.estadoGeneral || 'Con energía',
          energia: draftReadiness.energia,
          estres: draftReadiness.estres,
          sueno: draftReadiness.sueno,
          alimentacion: draftReadiness.alimentacion || 4,
          dolorArticular: Boolean(draftReadiness.zonaDolor),
          zonaDolor: draftReadiness.zonaDolor,
          observacionAlumno: (draftReadiness.observacionAlumno || '').trim()
        })
      );
      isEditingSaludHoy = false;
      isSaludFormOpen = false;
      const formattedDate = fecha.split('-').reverse().join('/');
      showToast(`✓ Estado psicofísico guardado (${formattedDate}).`);
      render();
    },

    'delete-readiness-log': el => {
      const logId = el.getAttribute('data-log-id');
      if (!logId) return;
      Store.commit(s => Engine.borrarReadiness(s, logId));
      showToast('Registro de salud eliminado.');
      render();
    },

    'nav-salud-cal-mes': el => {
      const delta = Number(el.getAttribute('data-delta'));
      if (delta === 0) {
        const hoyParts = Engine.todayISO().split('-').map(Number);
        saludCalYear = hoyParts[0];
        saludCalMonth = hoyParts[1];
      } else {
        const d = new Date(saludCalYear, saludCalMonth - 1 + delta, 1, 12, 0, 0);
        saludCalYear = d.getFullYear();
        saludCalMonth = d.getMonth() + 1;
      }
      render();
    },

    'open-salud-dia-modal': el => {
      const fecha = el.getAttribute('data-date');
      if (!fecha) return;
      activeModal = { type: 'salud-dia', fecha };
      renderModals();
    },

    'edit-salud-dia-desde-modal': el => {
      const date = el.getAttribute('data-date');
      if (!date) return;
      const state = Store.getState();
      const uKey = Store.user ? Store.user.username : 'anon';
      resetDraftReadinessParaFecha(state, date, uKey);
      isSaludFormOpen = true;
      isEditingSaludHoy = true;
      skipNextSaludCapture = true;
      activeModal = null;
      render();
      try {
        const sc = document.getElementById('salud-scroll-root');
        if (sc) sc.scrollTo({ top: 0, behavior: 'smooth' });
        else window.scrollTo({ top: 0, behavior: 'smooth' });
      } catch (_) {}
    },

    'toggle-perfil-collapse': () => {
      captureSaludDraftsFromDOM();
      isPerfilOpen = !isPerfilOpen;
      if (isPerfilOpen) {
        isSaludLogsOpen = false;
        isSaludFotosOpen = false;
      }
      render();
    },

    'toggle-perfil-dia': el => {
      // Capturamos los campos de texto del DOM actual para no perder nada del Check-in ni de la Ficha Física
      captureSaludDraftsFromDOM();

      const dia = el.getAttribute('data-dia');
      if (!dia) return;

      if (!Array.isArray(draftPerfil.diasSemana)) {
        draftPerfil.diasSemana = [];
      }
      if (draftPerfil.diasSemana.includes(dia)) {
        draftPerfil.diasSemana = draftPerfil.diasSemana.filter(d => d !== dia);
      } else {
        draftPerfil.diasSemana = [...draftPerfil.diasSemana, dia];
      }

      Store.commit(s =>
        Engine.actualizarPerfilFisico(s, {
          ...draftPerfil
        })
      );
      render();
    },

    'save-perfil-fisico': () => {
      // Capturamos primero los valores actuales del Check-in para que jamás se modifiquen ni reseteen
      captureSaludDraftsFromDOM();
      const pesoClean = String(draftPerfil.pesoKg || '').trim();
      const pesoParsed = pesoClean ? Engine.parseDecimal(pesoClean, '') : '';
      draftPerfil.pesoKg = pesoParsed !== '' ? String(pesoParsed) : '';

      Store.commit(s =>
        Engine.actualizarPerfilFisico(s, {
          edad: draftPerfil.edad,
          pesoKg: draftPerfil.pesoKg,
          alturaCm: draftPerfil.alturaCm,
          diasSemana: draftPerfil.diasSemana,
          horarioHabitual: draftPerfil.horarioHabitual,
          lesiones: draftPerfil.lesiones,
          objetivoCorto: draftPerfil.objetivoCorto
        })
      );
      showToast('✓ Ficha física, días y horario guardados con éxito.');
      render();
    },

    // --- MODO DUAL Y ACCIONES DEL DOCENTE ---
    'switch-vista-activa': el => {
      const vista = el.getAttribute('data-vista') || 'alumno';
      if (typeof Store.setVistaActiva === 'function') {
        Store.setVistaActiva(vista);
      }
      layoutMode = getAutoLayoutMode();
      docenteSyncStatus = '';
      render();
      if (vista === 'docente') {
        const lista = getDocenteListaAlumnos(Store.user);
        const target = lista.find(a => a.username === selectedAlumnoUsername) || lista[0];
        if (target && typeof Store.descargarAlumnoPorCodigoNube === 'function') {
          Store.descargarAlumnoPorCodigoNube(target.codigoAlumno, target.username).then(r => {
            if (r && r.foundInCloud && r.changed !== false) {
              docenteSyncStatus = 'Actualizado desde la nube';
              if (isDocenteView()) render();
            }
          }).catch(() => {});
        }
      } else if (typeof Store.descargarCambiosDocenteNube === 'function') {
        Store.descargarCambiosDocenteNube().then(res => {
          if (res && res.applied) {
            showToast(`✓ ${res.coachName} actualizó tus ejercicios`);
            render();
          }
        }).catch(() => {});
      }
    },

    'toggle-vista-docente-slide': () => {
      const enDocente = isDocenteView();
      if (enDocente) {
        if (typeof Store.setVistaActiva === 'function') {
          Store.setVistaActiva('alumno');
        }
        layoutMode = getAutoLayoutMode();
        docenteSyncStatus = '';
        render();
        if (typeof Store.descargarCambiosDocenteNube === 'function') {
          Store.descargarCambiosDocenteNube().then(res => {
            if (res && res.applied) {
              showToast(`✓ ${res.coachName} actualizó tus ejercicios`);
              render();
            }
          }).catch(() => {});
        }
      } else {
        if (Store.user && !Store.user.esDocente && typeof Store.setModoDocente === 'function') {
          Store.setModoDocente(true);
        }
        if (typeof Store.setVistaActiva === 'function') {
          Store.setVistaActiva('docente');
        }
        layoutMode = getAutoLayoutMode();
        docenteSyncStatus = '';
        render();
        const lista = getDocenteListaAlumnos(Store.user);
        const target = lista.find(a => a.username === selectedAlumnoUsername) || lista[0];
        if (target && typeof Store.descargarAlumnoPorCodigoNube === 'function') {
          Store.descargarAlumnoPorCodigoNube(target.codigoAlumno, target.username).then(r => {
            if (r && r.foundInCloud && r.changed !== false) {
              docenteSyncStatus = 'Actualizado desde la nube';
              if (isDocenteView()) render();
            }
          }).catch(() => {});
        }
      }
    },

    'toggle-modo-docente': () => {
      const cur = Boolean(Store.user && Store.user.esDocente);
      if (typeof Store.setModoDocente === 'function') {
        const next = Store.setModoDocente(!cur);
        layoutMode = getAutoLayoutMode();
        showToast(next ? '✓ Modo Docente activado. Podés cambiar desde el header.' : 'Modo Docente desactivado.');
        render();
      }
    },

    'toggle-share-docente': () => {
      const cur = !(Store.user && Store.user.compartirConDocente === false);
      if (typeof Store.setCompartirConDocente === 'function') {
        const next = Store.setCompartirConDocente(!cur);
        showToast(next ? '✓ Compartiendo progreso por tu código (sin fotos).' : 'Compartir con docente pausado.');
        render();
      }
    },

    'sync-alumno-now': async () => {
      showToast('Sincronizando con la nube...');
      const up = typeof Store.sincronizarAlumnoNube === 'function' ? await Store.sincronizarAlumnoNube() : null;
      const down = typeof Store.descargarCambiosDocenteNube === 'function' ? await Store.descargarCambiosDocenteNube() : null;
      if (down && down.applied) {
        showToast(`✓ Cambios de ${down.coachName} aplicados y datos subidos.`);
      } else if (up && up.ok) {
        showToast('✓ Histórico y sesión actualizados para tu docente.');
      } else {
        showToast('Sin conexión ahora: se sincronizará al reconectar.');
      }
      render();
    },

    'open-link-alumno-modal': () => {
      activeModal = { type: 'link-alumno-modal' };
      renderModals();
    },

    'docente-submit-link': async () => {
      const codeEl = document.getElementById('link-alumno-code');
      const nameEl = document.getElementById('link-alumno-name');
      const code = codeEl ? codeEl.value.trim() : '';
      const name = nameEl ? nameEl.value.trim() : '';
      const res = Store.vincularAlumnoPorCodigo(code, name);
      if (!res.ok) {
        showToast(res.error);
        return;
      }
      selectedAlumnoUsername = res.alumno.username;
      activeModal = null;
      docenteSyncStatus = 'Buscando datos en la nube...';
      render();
      if (typeof Store.descargarAlumnoPorCodigoNube === 'function') {
        const cloudRes = await Store.descargarAlumnoPorCodigoNube(res.alumno.codigoAlumno, res.alumno.username);
        docenteSyncStatus = cloudRes && cloudRes.foundInCloud
          ? 'Datos descargados de la nube'
          : 'Vinculado (se sincronizará cuando el alumno abra su app)';
        showToast(cloudRes && cloudRes.foundInCloud
          ? `✓ ${cloudRes.displayName || res.alumno.displayName} sincronizado.`
          : res.mensaje);
        render();
      } else {
        showToast(res.mensaje);
      }
    },

    'docente-set-tab': el => {
      const raw = el.getAttribute('data-tab');
      const normMap = { hoy: 'sesion', historico: 'evolutivo', salud: 'seguimiento', rutinas: 'seguimiento' };
      const t = normMap[raw] || raw;
      if (!['sesion', 'evolutivo', 'seguimiento'].includes(t)) return;
      docenteSubTab = t;
      render();
    },

    'toggle-docente-rutinas-base': () => {
      docenteShowRutinasBase = !docenteShowRutinasBase;
      render();
    },

    'docente-refresh-alumno': async el => {
      const uname = el.getAttribute('data-username');
      const code = el.getAttribute('data-code');
      if (!uname || !code || typeof Store.descargarAlumnoPorCodigoNube !== 'function') return;
      docenteSyncStatus = 'Sincronizando...';
      render();
      const res = await Store.descargarAlumnoPorCodigoNube(code, uname);
      docenteSyncStatus = res && res.foundInCloud ? 'Actualizado recién' : 'Sin novedades en la nube';
      showToast(res && res.foundInCloud ? '✓ Datos del alumno actualizados.' : 'Aún no hay datos en la nube para este código.');
      render();
    },

    'docente-unlink-alumno': el => {
      const uname = el.getAttribute('data-username');
      if (!uname || typeof Store.desvincularAlumno !== 'function') return;
      Store.desvincularAlumno(uname);
      if (selectedAlumnoUsername === uname) {
        const rest = getDocenteListaAlumnos(Store.user);
        selectedAlumnoUsername = rest[0] ? rest[0].username : null;
      }
      showToast('Alumno quitado de tu lista.');
      render();
    },

    'open-docente-edit-ej-dia': el => {
      activeModal = {
        type: 'docente-edit-ej-dia',
        targetUser: el.getAttribute('data-target-username'),
        ejercicioId: el.getAttribute('data-ejercicio-id'),
        movId: el.getAttribute('data-mov-id') || '',
        bloque: el.getAttribute('data-bloque') || 'A',
        nombre: el.getAttribute('data-nombre') || 'Ejercicio',
        series: el.getAttribute('data-series') || '3',
        reps: el.getAttribute('data-reps') || '8-10',
        peso: el.getAttribute('data-peso') || '0',
        rpe: el.getAttribute('data-rpe') || '',
        notas: el.getAttribute('data-notas') || ''
      };
      renderModals();
    },

    'docente-aplicar-sugerencia': el => {
      const p = el.getAttribute('data-peso');
      const r = el.getAttribute('data-reps');
      const pesoEl = document.getElementById('doc-edit-peso');
      const repsEl = document.getElementById('doc-edit-reps');
      if (pesoEl && p != null && p !== '') pesoEl.value = p;
      if (repsEl && r != null && r !== '') repsEl.value = r;
      showToast(`✓ Sugerido aplicado: ${p || 0} kg × ${r || ''}`);
    },

    'docente-submit-edit-ej-dia': () => {
      if (!activeModal || activeModal.type !== 'docente-edit-ej-dia' || !activeModal.targetUser) return;
      const bloque = document.getElementById('doc-edit-bloque')?.value || activeModal.bloque || 'A';
      const seriesObjetivo = Number(document.getElementById('doc-edit-series')?.value) || 3;
      const repsObjetivo = (document.getElementById('doc-edit-reps')?.value || '').trim() || '8-10';
      const pesoObjetivo = Engine.parseDecimal(document.getElementById('doc-edit-peso')?.value, 0);
      const rpeRaw = document.getElementById('doc-edit-rpe')?.value || '';
      const rpeObjetivo = rpeRaw !== '' ? Number(rpeRaw) : null;
      const notas = (document.getElementById('doc-edit-notas')?.value || '').trim();
      const targetUser = activeModal.targetUser;
      const ejercicioId = activeModal.ejercicioId;
      const movId = activeModal.movId || '';

      Store.commitForUser(targetUser, s =>
        Engine.docenteGuardarEjercicioDelDia(s, {
          ejercicioId,
          movId,
          bloque,
          seriesObjetivo,
          repsObjetivo,
          pesoObjetivo,
          rpeObjetivo,
          notas
        })
      );
      activeModal = null;
      docenteSyncStatus = 'Cambios enviados al alumno';
      showToast('✓ Ejercicio del día actualizado para el alumno.');
      render();
    },

    'docente-remove-ej-dia': el => {
      const targetUser = el.getAttribute('data-target-username');
      const ejercicioId = el.getAttribute('data-ejercicio-id');
      const movId = el.getAttribute('data-mov-id') || '';
      const bloque = el.getAttribute('data-bloque') || '';
      if (!targetUser || !ejercicioId) return;
      Store.commitForUser(targetUser, s =>
        Engine.docenteQuitarEjercicioDelDia(s, { ejercicioId, movId, bloque })
      );
      docenteSyncStatus = 'Cambios enviados al alumno';
      showToast('Ejercicio quitado del día del alumno.');
      render();
    },

    'trainer-link-alumno': async () => {
      const code = document.getElementById('trainer-code-input').value.trim();
      const name = document.getElementById('trainer-name-input').value.trim();
      const res = Store.vincularAlumnoPorCodigo(code, name);
      if (res.ok) {
        selectedAlumnoUsername = res.alumno.username;
        docenteSyncStatus = 'Buscando datos en la nube...';
        render();
        if (typeof Store.descargarAlumnoPorCodigoNube === 'function') {
          const cloudRes = await Store.descargarAlumnoPorCodigoNube(res.alumno.codigoAlumno, res.alumno.username);
          docenteSyncStatus = cloudRes && cloudRes.foundInCloud
            ? 'Datos descargados de la nube'
            : 'Vinculado (se sincronizará cuando el alumno abra su app)';
          showToast(cloudRes && cloudRes.foundInCloud
            ? `✓ ${cloudRes.displayName || res.alumno.displayName} sincronizado.`
            : res.mensaje);
          render();
        } else {
          showToast(res.mensaje);
        }
      } else {
        showToast(res.error);
      }
    },

    'trainer-select-alumno': el => {
      selectedAlumnoUsername = el.getAttribute('data-username');
      docenteSyncStatus = '';
      render();
      const lista = getDocenteListaAlumnos(Store.user);
      const al = lista.find(x => x.username === selectedAlumnoUsername);
      if (al && typeof Store.descargarAlumnoPorCodigoNube === 'function') {
        Store.descargarAlumnoPorCodigoNube(al.codigoAlumno, al.username).then(r => {
          if (r && r.foundInCloud && r.changed !== false && selectedAlumnoUsername === al.username) {
            docenteSyncStatus = 'Actualizado desde la nube';
            if (isDocenteView()) render();
          }
        }).catch(() => {});
      }
    },

    'trainer-add-observacion': el => {
      const targetUser = el.getAttribute('data-target-username');
      const categoria = document.getElementById('trainer-obs-cat').value;
      const texto = document.getElementById('trainer-obs-text').value.trim();
      if (!texto || !targetUser) return;

      Store.commitForUser(targetUser, s =>
        Engine.agregarObservacion(s, {
          autor: Store.user ? Store.user.displayName : 'Profesor',
          rolAutor: 'profesor',
          categoria,
          texto
        })
      );
      showToast('✓ Observación clínica registrada en la cuenta del alumno.');
      render();
    },

    // --- CUENTA Y BACKUP ---
    'reset-account-zero': () => {
      Store.resetCurrentAccountToZero();
      activeModal = null;
      syncSaludDraftsWithState(Store.getState(), true);
      showToast('Cuenta reiniciada a cero (Catálogo de ejercicios conservado).');
      render();
    },

    'export-backup': () => {
      const jsonStr = Store.exportBackupJSON();
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `fitness_miniapp_${Store.user.username}_${Engine.todayISO()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('✓ Backup descargado.');
    },

    'save-entrada-estandar': () => {
      Store.commit(s => Engine.guardarEntradaEstandarDesdeSesion(s));
      const std = Engine.getEntradaEstandar(Store.getState());
      showToast(`✓ Entrada estándar guardada (${std.activacion.length} act · ${std.movilidad.length} mov).`);
      render();
    },

    'open-entrada-estandar-modal': () => {
      activeModal = { type: 'entrada-estandar' };
      renderModals();
    },

    'estandar-move-item': el => {
      const seg = el.getAttribute('data-segmento');
      const ejId = el.getAttribute('data-ejercicio-id');
      const dir = el.getAttribute('data-dir');
      if (!ejId || !dir) return;
      Store.commit(s => Engine.reordenarEntradaEstandar(s, seg, ejId, dir));
      renderModals();
    },

    'estandar-remove-item': el => {
      const seg = el.getAttribute('data-segmento');
      const ejId = el.getAttribute('data-ejercicio-id');
      if (!ejId) return;
      Store.commit(s => Engine.quitarDeEntradaEstandar(s, seg, ejId));
      showToast('Quitado de la entrada estándar.');
      renderModals();
    },

    'open-edit-estandar-item': el => {
      const seg = el.getAttribute('data-segmento');
      const ejId = el.getAttribute('data-ejercicio-id');
      if (!ejId) return;
      activeModal = { type: 'edit-estandar-item', segmento: seg, ejercicioId: ejId };
      renderModals();
    },

    'submit-edit-estandar-item': () => {
      if (!activeModal || activeModal.type !== 'edit-estandar-item') return;
      const seg = activeModal.segmento;
      const ejId = activeModal.ejercicioId;
      const series = document.getElementById('std-item-series')?.value;
      const reps = document.getElementById('std-item-reps')?.value;
      const pesoEl = document.getElementById('std-item-peso');
      const notas = document.getElementById('std-item-notas')?.value;
      const patch = { seriesObjetivo: series, repsObjetivo: reps, notas };
      if (pesoEl) patch.pesoObjetivo = pesoEl.value;
      Store.commit(s => Engine.editarItemEntradaEstandar(s, seg, ejId, patch));
      activeModal = { type: 'entrada-estandar' };
      showToast('✓ Cambios guardados en tu estándar.');
      render();
    },

    'apply-estandar-to-today': () => {
      Store.commit(s => Engine.aplicarEntradaEstandarASesion(s));
      activeModal = null;
      showToast('✓ Activación y movilidad estándar cargadas en la sesión.');
      render();
    }
  };

  // ==========================================
  // 12. LISTENERS DELEGADOS GLOBALES (CLICK, SUBMIT, INPUT, CHANGE, ESCAPE)
  // ==========================================
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && activeModal) {
      e.preventDefault();
      if (activeModal.type === 'view-ejercicio' && previousModal) {
        activeModal = previousModal;
        previousModal = null;
      } else {
        activeModal = null;
        previousModal = null;
      }
      renderModals();
    }
  });

  document.addEventListener('click', e => {
    // Cerrar modal si se hace clic en el fondo oscuro (overlay)
    if (e.target && e.target.id === 'modal-overlay' && activeModal) {
      if (activeModal.type === 'view-ejercicio' && previousModal) {
        activeModal = previousModal;
        previousModal = null;
      } else {
        activeModal = null;
        previousModal = null;
      }
      renderModals();
      return;
    }

    const target = e.target.closest('[data-action]');
    if (!target) return;
    if (target.tagName === 'FORM' || target.tagName === 'INPUT' || target.tagName === 'SELECT') return;

    const actionName = target.getAttribute('data-action');
    if (typeof actions[actionName] === 'function') {
      e.preventDefault();
      accionEnCurso = true;
      try { actions[actionName](target, e); } finally {
        accionEnCurso = false;
        if (renderPendiente && !dragState) {
          renderPendiente = false;
          render();
        }
      }
    }
  });

  document.addEventListener('submit', e => {
    const target = e.target.closest('form[data-action]');
    if (!target) return;
    e.preventDefault();
    const actionName = target.getAttribute('data-action');
    if (typeof actions[actionName] === 'function') {
      accionEnCurso = true;
      try { actions[actionName](target, e); } finally {
        accionEnCurso = false;
        if (renderPendiente && !dragState) {
          renderPendiente = false;
          render();
        }
      }
    }
  });

  document.addEventListener('input', e => {
    if (e.target && e.target.dataset && e.target.dataset.discosFor) {
      const box = document.getElementById(`discos-${e.target.dataset.discosFor}`);
      if (box) box.textContent = Engine.calcularDiscos(Engine.parseDecimal(e.target.value, 0)).texto;
      return;
    }
    if (e.target && e.target.id === 'sug-mensaje') {
      draftSugerenciaTexto = e.target.value;
      return;
    }
    if (e.target && e.target.dataset && e.target.dataset.live === 'set-bg-dim') {
      document.documentElement.style.setProperty('--bg-dim', `${Number(e.target.value) || 0}%`);
      return;
    }
    const target = e.target.closest('input[data-action="search-catalog"]');
    if (target) {
      catalogoBusqueda = target.value;
      renderModals();
      const input = document.getElementById('catalog-search-input');
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
      return;
    }

    if (e.target && e.target.id === 'custom-ej-nombre') {
      const simBox = document.getElementById('custom-ej-similares');
      if (simBox && typeof Engine.buscarEjerciciosSimilares === 'function') {
        const sims = Engine.buscarEjerciciosSimilares(e.target.value, (Store.getState()?.ejercicios) || [], 3);
        if (sims.length > 0) {
          simBox.style.display = 'flex';
          simBox.innerHTML = `<small>¿Ya existe en el catálogo?</small>` + sims.map(s =>
            `<button type="button" class="sim-ej-btn" data-action="pick-similar-ej" data-ejercicio-id="${h(s.id)}">${h(s.nombre)}</button>`
          ).join('');
        } else {
          simBox.style.display = 'none';
          simBox.innerHTML = '';
        }
      }
      return;
    }

    const histTarget = e.target.closest('input[data-action="search-historial"]');
    if (histTarget) {
      historialBusqueda = histTarget.value;
      render();
      const histInput = document.getElementById('historial-search-input');
      if (histInput) {
        histInput.focus();
        histInput.setSelectionRange(histInput.value.length, histInput.value.length);
      }
      return;
    }

    const evoFilterTarget = e.target.closest('input[data-action="filter-evolucion-ej"]');
    if (evoFilterTarget) {
      evolucionEjFiltro = evoFilterTarget.value;
      render();
      const evoInput = document.getElementById('evolucion-ej-filter');
      if (evoInput) {
        evoInput.focus();
        evoInput.setSelectionRange(evoInput.value.length, evoInput.value.length);
      }
      return;
    }

    const docHistFilterTarget = e.target.closest('input[data-action="filter-docente-hist-ej"]');
    if (docHistFilterTarget) {
      docenteEjHistFiltro = docHistFilterTarget.value;
      const box = document.getElementById('docente-hist-results');
      if (box && isDocenteView()) {
        const lista = getDocenteListaAlumnos(Store.user);
        const al = lista.find(a => a.username === selectedAlumnoUsername) || lista[0];
        const stAl = al ? Store.getUserState(al.username) : null;
        if (stAl) {
          const resAl = Engine.computeResumenDocenteAlumno(stAl, Engine.todayISO());
          box.innerHTML = renderDocenteHistItemsHtml(resAl.ejerciciosHistorial || [], docenteEjHistFiltro);
          return;
        }
      }
      render();
      const docHistInput = document.getElementById('docente-ej-hist-filter');
      if (docHistInput) {
        docHistInput.focus();
        docHistInput.setSelectionRange(docHistInput.value.length, docHistInput.value.length);
      }
      return;
    }
  });

  /** Comprime una imagen (archivo o portapapeles) y la suma a las capturas del borrador de sugerencia. */
  function procesarYGuardarCaptura(blobOrFile) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = ev => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const maxDim = 720;
          let w = img.width;
          let h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w > h) {
              h = Math.round((h * maxDim) / w);
              w = maxDim;
            } else {
              w = Math.round((w * maxDim) / h);
              h = maxDim;
            }
          }
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
          draftSugerenciaCapturas.push(dataUrl);
          resolve(dataUrl);
        };
        img.onerror = reject;
        img.src = ev.target.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(blobOrFile);
    });
  }

  document.addEventListener('paste', async e => {
    if (!activeModal || activeModal.type !== 'sugerencias') return;
    const items = (e.clipboardData || window.clipboardData)?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.indexOf('image') !== -1) {
        const file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          const curTextarea = document.getElementById('sug-mensaje');
          if (curTextarea) draftSugerenciaTexto = curTextarea.value;
          await procesarYGuardarCaptura(file);
          showToast('✓ Captura pegada desde el portapapeles');
          renderModals();
          break;
        }
      }
    }
  });

  /** Lee una imagen, la recorta/escala y la devuelve como JPEG comprimido (data URL). */
  function comprimirImagen(file, { maxDim = 1280, calidad = 0.76, cuadrada = false } = {}) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = ev => {
        const img = new Image();
        img.onerror = reject;
        img.onload = () => {
          let sx = 0, sy = 0, sw = img.width, sh = img.height;
          if (cuadrada) {
            const lado = Math.min(sw, sh);
            sx = Math.round((sw - lado) / 2);
            sy = Math.round((sh - lado) / 2);
            sw = sh = lado;
          }
          const escala = Math.min(1, maxDim / Math.max(sw, sh));
          const w = Math.max(1, Math.round(sw * escala));
          const hh = Math.max(1, Math.round(sh * escala));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = hh;
          canvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, w, hh);
          resolve(canvas.toDataURL('image/jpeg', calidad));
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  const changeHandlers = {
    'select-evolucion-ej': el => {
      evolucionEjercicioId = el.value || null;
      render();
    },
    'pick-accent-color': el => {
      if (/^#[0-9a-fA-F]{6}$/.test(el.value)) Store.setAestheticPreference({ accentColor: el.value.toUpperCase() });
    },
    // Un fondo claro pide tema claro y uno oscuro, tema oscuro: se acomoda solo para que el texto siempre se lea.
    'pick-bg-color': el => {
      if (!/^#[0-9a-fA-F]{6}$/.test(el.value)) return;
      const color = el.value.toUpperCase();
      const claro = Store.colorLuminance(color) > 0.35;
      Store.setAestheticPreference(claro ? { bgColorLight: color } : { bgColorDark: color });
      const deseado = claro ? 'light' : 'dark';
      if (getEffectiveTheme() !== deseado) {
        Store.setThemePreference(deseado);
        showToast(claro ? 'Fondo claro: pasamos al tema claro' : 'Fondo oscuro: pasamos al tema oscuro');
      }
    },
    'set-bg-dim': el => {
      Store.setAestheticPreference({ bgDim: Number(el.value) || 0 });
    },
    'upload-bg-photo': async el => {
      const file = el.files && el.files[0];
      if (!file) return;
      try {
        let data = await comprimirImagen(file, { maxDim: 1280, calidad: 0.72 });
        if (!Store.setBackgroundPhoto(data)) {
          data = await comprimirImagen(file, { maxDim: 800, calidad: 0.6 });
          if (!Store.setBackgroundPhoto(data)) {
            showToast('No hay espacio para guardar esa foto en este teléfono.');
            return;
          }
        }
        Store.setAestheticPreference({ bgPattern: 'foto' });
      } catch (_) {
        showToast('No se pudo leer esa imagen. Probá con otra.');
      }
    },
    'upload-avatar': async el => {
      const file = el.files && el.files[0];
      if (!file || !activeModal || activeModal.type !== 'perfil') return;
      try {
        const data = await comprimirImagen(file, { maxDim: 320, calidad: 0.82, cuadrada: true });
        const nombreEl = document.getElementById('perfil-nombre');
        activeModal = { ...activeModal, avatar: data, nombre: nombreEl ? nombreEl.value : activeModal.nombre };
        renderModals();
      } catch (_) {
        showToast('No se pudo leer esa imagen. Probá con otra.');
      }
    }
  };

  document.addEventListener('change', e => {
    const custom = e.target.closest('[data-change]');
    if (custom && changeHandlers[custom.getAttribute('data-change')]) {
      accionEnCurso = true;
      try { changeHandlers[custom.getAttribute('data-change')](custom); } finally { accionEnCurso = false; }
      return;
    }

    const dateInput = e.target.closest('input[data-action="change-readiness-date"]');
    if (dateInput) {
      if (actions['change-readiness-date']) actions['change-readiness-date'](dateInput);
      return;
    }

    const movSelect = e.target.closest('select[data-action="select-movilidad-preset"]');
    if (movSelect) {
      const opt = movSelect.options[movSelect.selectedIndex];
      if (opt) {
        const nomEl = document.getElementById('mov-nombre');
        const serEl = document.getElementById('mov-series');
        const repEl = document.getElementById('mov-reps');
        const pesEl = document.getElementById('mov-peso');
        const notEl = document.getElementById('mov-notas');
        if (nomEl) nomEl.value = opt.getAttribute('data-nombre') || '';
        if (serEl) serEl.value = opt.getAttribute('data-series') || '2';
        if (repEl) repEl.value = opt.getAttribute('data-reps') || '15';
        if (pesEl) pesEl.value = opt.getAttribute('data-peso') || '0';
        if (notEl) notEl.value = opt.getAttribute('data-notas') || '';
      }
      return;
    }


    const fileInput = e.target.closest('input[type="file"][data-action]');
    if (!fileInput) return;
    const actionName = fileInput.getAttribute('data-action');

    if (actionName === 'upload-sugerencia-capturas') {
      const files = Array.from(fileInput.files || []);
      if (files.length === 0) return;
      const curTextarea = document.getElementById('sug-mensaje');
      if (curTextarea) draftSugerenciaTexto = curTextarea.value;

      let processed = 0;
      files.slice(0, 4).forEach(file => {
        const reader = new FileReader();
        reader.onload = ev => {
          const img = new Image();
          img.onload = () => {
            const canvas = document.createElement('canvas');
            const maxDim = 720;
            let w = img.width;
            let h = img.height;
            if (w > maxDim || h > maxDim) {
              if (w > h) {
                h = Math.round((h * maxDim) / w);
                w = maxDim;
              } else {
                w = Math.round((w * maxDim) / h);
                h = maxDim;
              }
            }
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, w, h);
            draftSugerenciaCapturas.push(canvas.toDataURL('image/jpeg', 0.78));
            processed++;
            if (processed === Math.min(files.length, 4)) {
              showPhotoOptions = false;
              showToast(`✓ ${processed} captura(s) adjuntada(s).`);
              renderModals();
            }
          };
          img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
      });
      return;
    }

    if (actionName === 'upload-local-checkin-photo') {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const origin = fileInput.getAttribute('data-origin') || 'salud';
      const fallbackFecha = fileInput.getAttribute('data-fecha') || Engine.todayISO();
      fileInput.value = '';
      const st = Store.getState();
      const pesoKg = (st && st.perfil && st.perfil.pesoKg) || '';
      extractPhotoCaptureDate(file, fallbackFecha).then(info => {
        const fechaReal = info.fechaISO || fallbackFecha;
        generarImagenConMarcaDeAgua(file, fechaReal, pesoKg, 'Solo local', dataUrl => {
          Store.commit(s => Engine.agregarFoto(s, {
            fecha: fechaReal,
            fechaCaptura: fechaReal,
            hora: info.hora,
            pesoKg,
            origen: origin,
            autor: Store.user ? Store.user.displayName : 'Alumno',
            dataUrl
          }));
          if (Store.lastSaveError === 'QUOTA_EXCEEDED') {
            showToast('No queda espacio en el almacenamiento de este teléfono para otra foto. Borrá alguna anterior.');
            return;
          }
          showToast(`✓ Foto guardada localmente (${formatFechaDMY(fechaReal)}). Solo visible en tu teléfono.`);
          render();
        }, { hora: info.hora, soloLocalLabel: true });
      });
      return;
    }

    if (actionName === 'upload-watermarked-photo') {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const targetUser = fileInput.getAttribute('data-target-user') || '';
      const st = targetUser ? Store.getUserState(targetUser) : Store.getState();
      const pesoInput = document.getElementById('foto-peso-input');
      const notaInput = targetUser
        ? document.getElementById('trainer-foto-nota')
        : document.getElementById('foto-nota-input');

      const pesoRaw = pesoInput ? pesoInput.value.trim() : '';
      const pesoKg = pesoRaw ? Engine.parseDecimal(pesoRaw, '') : ((st.perfil && st.perfil.pesoKg) || '');
      const nota = notaInput ? notaInput.value.trim() : '';
      const autor = targetUser ? 'Profesor' : 'Alumno';

      generarImagenConMarcaDeAgua(file, Engine.todayISO(), pesoKg, autor, dataUrl => {
        const mutator = s => Engine.agregarFoto(s, { pesoKg, nota, autor, dataUrl });
        if (targetUser) {
          Store.commitForUser(targetUser, mutator);
        } else {
          Store.commit(mutator);
        }
        showToast('✓ Foto guardada con sello de agua de fecha y peso.');
        render();
      });
    } else if (actionName === 'import-backup') {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = ev => {
        const res = Store.importBackupJSON(ev.target.result);
        if (res.ok) {
          syncSaludDraftsWithState(Store.getState(), true);
          showToast('✓ Respaldo restaurado.');
          render();
        } else {
          showToast(res.error);
        }
      };
      reader.readAsText(file);
    }
  });

  // ==========================================
  // 13. INICIALIZACIÓN
  // ==========================================
  // Los avisos del Store que llegan en segundo plano (sincronización, cambio de tema del sistema)
  // no deben redibujar la pantalla mientras hay un campo de texto en foco: en el teléfono eso
  // cierra el teclado. Se redibuja apenas el campo pierde el foco.
  function estaEscribiendo() {
    const el = document.activeElement;
    if (!el || el === document.body) return false;
    if (el.tagName === 'TEXTAREA') return true;
    return el.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'color', 'file', 'button', 'submit'].includes(el.type);
  }
  Store.subscribe(() => {
    if (accionEnCurso || (!accionEnCurso && estaEscribiendo())) {
      renderPendiente = true;
      return;
    }
    render();
  });
  // Seleccionar todo el contenido al enfocar un campo numérico para borrar o reemplazar sin reubicar el cursor
  let justFocusedSelectEl = null;
  document.addEventListener('focusin', e => {
    const el = e.target;
    if (!el || el.tagName !== 'INPUT') return;
    if (!el.matches('.ej-val-input, [data-select-on-focus="1"]')) return;
    justFocusedSelectEl = el;
    const selectAll = () => {
      if (document.activeElement !== el) return;
      try { el.setSelectionRange(0, (el.value || '').length); } catch (_) { try { el.select(); } catch (__) {} }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(selectAll);
    else setTimeout(selectAll, 0);
  });
  document.addEventListener('mouseup', e => {
    if (justFocusedSelectEl && e.target === justFocusedSelectEl) {
      e.preventDefault();
      justFocusedSelectEl = null;
    }
  });

  document.addEventListener('focusout', () => {
    if (!renderPendiente) return;
    setTimeout(() => {
      if (renderPendiente && !estaEscribiendo()) {
        renderPendiente = false;
        render();
      }
    }, 60);
  });

  Timer.subscribe(() => {
    renderFloatingTimer();
  });

  window.addEventListener('resize', () => {
    if (Store.user) {
      const newMode = getAutoLayoutMode();
      if (newMode !== layoutMode) {
        captureSaludDraftsFromDOM();
        layoutMode = newMode;
        render();
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Store.user && !isDocenteView() && typeof Store.descargarCambiosDocenteNube === 'function') {
      Store.descargarCambiosDocenteNube().then(res => {
        if (res && res.applied) {
          showToast(`✓ ${res.coachName || 'Tu profesor'} actualizó tus ejercicios`);
          render();
        }
      }).catch(() => {});
    }
  });

  window.addEventListener('DOMContentLoaded', () => {
    Store.init();
    layoutMode = getAutoLayoutMode();
    render();

    // Notificación automática al actualizarse la versión (una única vez por carga/versión)
    const LAST_SEEN_VERSION_KEY = 'gimnasio_last_seen_version';
    let updateToastShown = false;
    function notifyAppUpdatedOnce() {
      if (updateToastShown) return;
      updateToastShown = true;
      try { localStorage.setItem(LAST_SEEN_VERSION_KEY, APP_VERSION); } catch (_) {}
      showToast(`✓ Fitness MiniApp actualizada a v${APP_VERSION}.`, { duration: 5000 });
    }
    try {
      const lastVer = localStorage.getItem(LAST_SEEN_VERSION_KEY);
      if (lastVer !== APP_VERSION) {
        localStorage.setItem(LAST_SEEN_VERSION_KEY, APP_VERSION);
        if (lastVer) {
          setTimeout(() => notifyAppUpdatedOnce(), 800);
        }
      }
    } catch (_) {}

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        notifyAppUpdatedOnce();
      });
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./service-worker.js')
          .then(reg => console.log('[SW] Service Worker registrado en:', reg.scope))
          .catch(err => console.warn('[SW] Error al registrar Service Worker:', err));
      });
    }
  });

  // Fallback delegado para imágenes sin handlers inline (habilita CSP estricta sin 'unsafe-inline')
  document.addEventListener('error', e => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG') return;
    if (img.dataset.fallbackHandled) return;
    img.dataset.fallbackHandled = '1';
    if (img.dataset.fallbackSibling === 'true') {
      img.style.display = 'none';
      if (img.nextElementSibling) img.nextElementSibling.style.display = 'flex';
    } else if (img.dataset.fallbackSrc) {
      img.src = img.dataset.fallbackSrc;
    }
  }, true);
})();
