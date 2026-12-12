/**
 * js/store.js — Persistencia local aislada, Multiusuario (Alumno / Profesor), Vinculación por Código y WebAuthn
 *
 * Responsabilidades:
 * - Persistencia en localStorage bajo el espacio aislado: gimnasio_u_<username>.
 * - Roles soportados: 'alumno' y 'profesor'.
 * - Código único de alumno sencillo (ej. GYM-4821) generado automáticamente al crear cuenta.
 * - Vinculación en vivo: el profesor ingresa el código del alumno y puede ver/crear/editar su rutina,
 *   establecer observaciones clínicas y adjuntar fotos con marca de agua directamente en la cuenta del alumno.
 * - Toda mutación pasa por Store.commit(state => Engine.xxx(state, ...)) o Store.commitForUser(username, mutator).
 */

(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory(require('./engine.js'));
  } else {
    root.Store = factory(root.Engine);
  }
})(typeof window !== 'undefined' ? window : globalThis, function (Engine) {
  'use strict';

  const STORAGE_PREFIX = 'gimnasio_u_';
  const ACTIVE_USER_KEY = 'gimnasio_active_user';
  const USERS_INDEX_KEY = 'gimnasio_users_index';
  const FEEDBACK_INBOX_KEY = 'gimnasio_feedback_inbox';
  const THEME_PREF_KEY = 'gimnasio_theme_pref';

  // --- CONFIGURACIÓN SUPABASE EN LA NUBE (SINCRONIZACIÓN DE SUGERENCIAS) ---
  const SUPABASE_URL = 'https://sktscjrrtvjwsgbtkrse.supabase.co';
  const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNrdHNjanJydHZqd3NnYnRrcnNlIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMzODc0MjUsImV4cCI6MjEwODk2MzQyNX0.Ko6K6eOY20-nJj0qAX8F6VS8stE1s3p-cghouSvmscg';
  const SUGERENCIAS_SYNC_KEY = 'gym_vault_sugerencias_master_key_2026';
  const ADMIN_USERNAMES = new Set(['admin', 'juan']);
  const LEGAL_TERMS_VERSION = '1.1';
  const MAX_BACKUP_BYTES = 5 * 1024 * 1024;
  const loginAttempts = new Map();

  function generateRandomHex(bytes = 16) {
    try {
      if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
        const arr = new Uint8Array(bytes);
        crypto.getRandomValues(arr);
        return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
      }
    } catch (_) {}
    let out = '';
    while (out.length < bytes * 2) {
      out += Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
    }
    return out.slice(0, bytes * 2);
  }

  function generateVaultSyncKey() {
    return 'vaultk_' + generateRandomHex(16);
  }

  function normalizeAlumnoCode(rawCode) {
    return String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function getCoachChannelKey(rawCode) {
    const clean = normalizeAlumnoCode(rawCode);
    return clean ? ('gym_coach_v1_' + clean) : '';
  }

  function sanitizeObject(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(sanitizeObject);
    const clean = {};
    for (const key of Object.keys(obj)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      clean[key] = sanitizeObject(obj[key]);
    }
    return clean;
  }

  const Store = {
    user: null, // { username, displayName, email, role: 'alumno'|'profesor', esDocente: boolean, vistaActiva: 'alumno'|'docente', compartirConDocente: boolean, codigoAlumno, alumnosVinculados: [], isAdmin, hasWebAuthn }
    state: null,
    listeners: new Set(),
    isSyncing: false
  };

  function getUsersIndex() {
    try {
      const raw = localStorage.getItem(USERS_INDEX_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  function saveUsersIndex(index) {
    try {
      localStorage.setItem(USERS_INDEX_KEY, JSON.stringify(index));
    } catch (e) {
      console.error('Error guardando índice de usuarios:', e);
    }
  }

  function getStorageKey(username) {
    return `${STORAGE_PREFIX}${String(username || '').trim().toLowerCase()}`;
  }

  /**
   * Asegura que el estado leído de localStorage tenga siempre el catálogo estandarizado de ejercicios
   * y los campos nuevos de la versión 2, manteniendo vacíos los registros si el usuario recién empieza.
   */
  function normalizeState(rawState, codigoAlumno) {
    const base = Engine.seedInitialData(codigoAlumno);
    if (!rawState || typeof rawState !== 'object') return base;

    // Garantizar que estén todos los ejercicios del catálogo estandarizado con sus metadatos actualizados
    const existentesMap = new Map();
    (rawState.ejercicios || []).forEach(e => existentesMap.set(e.id, e));
    Engine.CATALOGO_EJERCICIOS.forEach(catEj => {
      if (!existentesMap.has(catEj.id)) {
        existentesMap.set(catEj.id, { ...catEj, deleted: false, updatedAt: Date.now() });
      } else {
        // Actualizar metadatos de catálogo como musculoActivo, svgTipo, grupoMuscular, etc.
        const prev = existentesMap.get(catEj.id);
        existentesMap.set(catEj.id, { ...prev, ...catEj, deleted: Boolean(prev.deleted) });
      }
    });

    return {
      ...base,
      ...rawState,
      codigoAlumno: rawState.codigoAlumno || codigoAlumno || base.codigoAlumno,
      perfil: { ...base.perfil, ...(rawState.perfil || {}) },
      ejercicios: Array.from(existentesMap.values()),
      rutinas: Array.isArray(rawState.rutinas) ? rawState.rutinas : [],
      entrenamientos: Array.isArray(rawState.entrenamientos) ? rawState.entrenamientos : [],
      series: Array.isArray(rawState.series) ? rawState.series : [],
      ejerciciosSesionHoy: Array.isArray(rawState.ejerciciosSesionHoy) ? rawState.ejerciciosSesionHoy : [],
      movilidad: Array.isArray(rawState.movilidad) ? rawState.movilidad : (Array.isArray(rawState.movilidadSesion) ? rawState.movilidadSesion : []),
      activacionesHoy: (rawState.activacionesHoy && typeof rawState.activacionesHoy === 'object') ? rawState.activacionesHoy : {},
      entradaEstandar: (rawState.entradaEstandar && typeof rawState.entradaEstandar === 'object')
        ? {
            activacion: Array.isArray(rawState.entradaEstandar.activacion) ? rawState.entradaEstandar.activacion : [],
            movilidad: Array.isArray(rawState.entradaEstandar.movilidad) ? rawState.entradaEstandar.movilidad : [],
            updatedAt: Number(rawState.entradaEstandar.updatedAt || 0) || null
          }
        : null,
      bloquesAmrap: Array.isArray(rawState.bloquesAmrap) ? rawState.bloquesAmrap : [],
      sugerencias: Array.isArray(rawState.sugerencias) ? rawState.sugerencias : [],
      readinessLogs: Array.isArray(rawState.readinessLogs) ? rawState.readinessLogs : [],
      observaciones: Array.isArray(rawState.observaciones) ? rawState.observaciones : [],
      fotos: Array.isArray(rawState.fotos) ? rawState.fotos : []
    };
  }

  /**
   * Inicializa el Store. Si no hay cuentas creadas aún, crea dos usuarios iniciales
   * con estado 100% limpio (sin rutinas ni entrenamientos cargados) para probar Alumno y Profesor:
   * - alumno: "juan" (Código: GYM-1024, PIN: 1234)
   * - profesor: "profe" (PIN: 1234)
   */
  Store.init = function () {
    Store.applyTheme();
    Store.applyAestheticPreference();
    if (typeof window !== 'undefined' && window.matchMedia) {
      try {
        const mq = window.matchMedia('(prefers-color-scheme: light)');
        if (mq.addEventListener) {
          mq.addEventListener('change', () => {
            if (Store.getThemePreference() === 'system') {
              Store.applyTheme('system');
              Store.notify();
            }
          });
        }
      } catch {}
    }

    let index = getUsersIndex();
    let needsResetClean = false;

    // Verificar si el índice antiguo no tenía roles o códigos de alumno
    if (index.length > 0 && !index.some(u => u.role === 'profesor' || u.codigoAlumno)) {
      needsResetClean = true;
    }

    if (index.length === 0 || needsResetClean) {
      const alumnoUser = {
        username: 'juan',
        displayName: 'Juan (Alumno)',
        email: 'juan@migimnasio.app',
        passwordHash: '1234',
        role: 'alumno',
        codigoAlumno: 'GYM-1024',
        vaultSyncKey: generateVaultSyncKey(),
        alumnosVinculados: [],
        isAdmin: true,
        hasWebAuthn: true,
        createdAt: Date.now()
      };
      const profeUser = {
        username: 'profe',
        displayName: 'Prof. Julián Vega',
        email: 'profe@migimnasio.app',
        passwordHash: '1234',
        role: 'profesor',
        codigoAlumno: 'PROFE-01',
        vaultSyncKey: generateVaultSyncKey(),
        alumnosVinculados: [],
        isAdmin: false,
        hasWebAuthn: true,
        createdAt: Date.now()
      };
      index = [alumnoUser, profeUser];
      saveUsersIndex(index);

      // Estado 100% limpio (sin rutinas ni series previas, solo catálogo estandarizado)
      localStorage.setItem(getStorageKey('juan'), JSON.stringify(Engine.seedInitialData('GYM-1024')));
      localStorage.setItem(getStorageKey('profe'), JSON.stringify(Engine.seedInitialData('PROFE-01')));
    }

    try {
      const activeRaw = localStorage.getItem(ACTIVE_USER_KEY);
      if (activeRaw) {
        const parsed = JSON.parse(activeRaw);
        const res = Store.login(parsed.username, parsed.passwordHash, true);
        if (res && res.ok) return res;
      }
    } catch (e) {
      console.warn('No hay sesión activa previa.', e);
    }
    // Si no hay sesión iniciada en este dispositivo/navegador, pedir usuario, contraseña y rol (Alumno o Profesor)
    Store.user = null;
    Store.state = null;
    return null;
  };

  /**
   * Hash determinístico síncrono con sal por usuario (formato h1$<hex>).
   */
  Store.hashPin = function (username, rawPin) {
    const cleanPin = String(rawPin || '');
    if (cleanPin.startsWith('h1$')) return cleanPin;
    const str = `jf_gym_v3::${String(username || '').trim().toLowerCase()}::${cleanPin}`;
    let h1 = 0xdeadbeef ^ str.length;
    let h2 = 0x41c6ce57 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 'h1$' + (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  };

  /**
   * Hash criptográfico con WebCrypto SHA-256 + sal aleatoria (formato s2$<salt>$<hex>).
   */
  Store.hashPinSecure = async function (username, rawPin, existingSalt = null) {
    const salt = existingSalt || generateRandomHex(8);
    const payload = `jf_gym_s2::${salt}::${String(username || '').trim().toLowerCase()}::${String(rawPin || '')}`;
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
      const buf = new TextEncoder().encode(payload);
      const digest = await crypto.subtle.digest('SHA-256', buf);
      const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      return `s2$${salt}$${hex}`;
    }
    return Store.hashPin(username, rawPin);
  };

  function checkRateLimit(cleanUser) {
    const rec = loginAttempts.get(cleanUser);
    if (!rec) return null;
    if (rec.blockedUntil && Date.now() < rec.blockedUntil) {
      const secs = Math.ceil((rec.blockedUntil - Date.now()) / 1000);
      return `Demasiados intentos fallidos. Esperá ${secs} s antes de reintentar.`;
    }
    return null;
  }

  function recordFailedAttempt(cleanUser) {
    const cur = loginAttempts.get(cleanUser) || { count: 0, blockedUntil: 0 };
    cur.count += 1;
    if (cur.count >= 5) {
      cur.blockedUntil = Date.now() + 30000;
      cur.count = 0;
    }
    loginAttempts.set(cleanUser, cur);
  }

  function clearAttempts(cleanUser) {
    loginAttempts.delete(cleanUser);
  }

  function completeLoginSession(found, index, passwordForUpgrade = '') {
    let indexUpdated = false;
    const unameLower = found.username.toLowerCase();

    if (passwordForUpgrade && !String(passwordForUpgrade).startsWith('h1$')) {
      const inputHash = Store.hashPin(found.username, passwordForUpgrade);
      if (found.passwordHash && !String(found.passwordHash).startsWith('h1$')) {
        found.passwordHash = inputHash;
        indexUpdated = true;
      }
      if (typeof Store.hashPinSecure === 'function' && !found.passwordDigest) {
        Store.hashPinSecure(found.username, passwordForUpgrade).then(digest => {
          const idx = getUsersIndex();
          const u = idx.find(x => x.username.toLowerCase() === unameLower);
          if (u && digest.startsWith('s2$')) {
            u.passwordDigest = digest;
            saveUsersIndex(idx);
          }
        }).catch(() => {});
      }
    }

    if (!found.codigoAlumno) {
      found.codigoAlumno = Engine.generateAlumnoCode(found.username);
      indexUpdated = true;
    }
    if (!found.vaultSyncKey) {
      found.vaultSyncKey = generateVaultSyncKey();
      indexUpdated = true;
    }
    const normalizedAdmin = ADMIN_USERNAMES.has(unameLower);
    if (Boolean(found.isAdmin) !== normalizedAdmin) {
      found.isAdmin = normalizedAdmin;
      indexUpdated = true;
    }
    const esDocente = Boolean(found.esDocente || found.role === 'profesor' || found.role === 'ambos');
    const rawVista = found.vistaActiva || (found.role === 'profesor' ? 'docente' : 'alumno');
    const vistaActiva = esDocente && rawVista === 'docente' ? 'docente' : 'alumno';
    const compartirConDocente = found.compartirConDocente !== false;

    if (Boolean(found.esDocente) !== esDocente || found.vistaActiva !== vistaActiva || found.compartirConDocente !== compartirConDocente) {
      found.esDocente = esDocente;
      found.vistaActiva = vistaActiva;
      found.compartirConDocente = compartirConDocente;
      indexUpdated = true;
    }

    if (indexUpdated) {
      saveUsersIndex(index);
    }

    Store.user = {
      username: found.username,
      displayName: found.displayName || found.username,
      email: found.email || '',
      role: found.role || 'alumno',
      esDocente,
      vistaActiva,
      compartirConDocente,
      codigoAlumno: found.codigoAlumno,
      vaultSyncKey: found.vaultSyncKey,
      alumnosVinculados: Array.isArray(found.alumnosVinculados) ? found.alumnosVinculados : [],
      isAdmin: normalizedAdmin,
      hasWebAuthn: Boolean(found.hasWebAuthn)
    };

    try {
      localStorage.setItem(
        ACTIVE_USER_KEY,
        JSON.stringify({
          username: found.username,
          passwordHash: found.passwordHash
        })
      );
    } catch (_) {}

    Store.loadState();
    Store.notify();

    // Sincronizar sugerencias, bóveda privada, snapshot para docente y cambios del docente
    Store.sincronizarSugerenciasNube().catch(() => {});
    if (typeof Store.sincronizarVaultUsuarioNube === 'function') {
      Store.sincronizarVaultUsuarioNube().catch(() => {});
    }
    if (typeof Store.sincronizarAlumnoNube === 'function') {
      Store.sincronizarAlumnoNube().catch(() => {});
    }
    if (typeof Store.descargarCambiosDocenteNube === 'function') {
      Store.descargarCambiosDocenteNube().then(res => {
        if (res && res.applied) Store.notify();
      }).catch(() => {});
    }

    return { ok: true, user: Store.user };
  }

  /**
   * Inicia sesión con usuario y contraseña (síncrono, con bloqueo tras 5 intentos fallidos).
   */
  Store.login = function (username, password, isRestore = false) {
    const cleanUser = (username || '').trim().toLowerCase();
    if (!isRestore) {
      const blockedMsg = checkRateLimit(cleanUser);
      if (blockedMsg) return { ok: false, error: blockedMsg };
    }

    const index = getUsersIndex();
    const found = index.find(u => u.username.toLowerCase() === cleanUser);

    if (!found) {
      if (!isRestore) recordFailedAttempt(cleanUser);
      return { ok: false, error: 'Usuario no encontrado. Creá tu cuenta nueva abajo.' };
    }

    const inputHash = Store.hashPin(found.username, password);
    const storedHash = String(found.passwordHash || '');
    const passwordMatches = storedHash === password || storedHash === inputHash;

    if (!isRestore && storedHash && !passwordMatches) {
      recordFailedAttempt(cleanUser);
      return { ok: false, error: 'Contraseña o PIN incorrecto.' };
    }

    clearAttempts(cleanUser);
    return completeLoginSession(found, index, isRestore ? '' : password);
  };

  /**
   * Inicia sesión verificando primero el digest SHA-256 con sal (WebCrypto) si existe.
   */
  Store.loginAsync = async function (username, password) {
    const cleanUser = (username || '').trim().toLowerCase();
    const blockedMsg = checkRateLimit(cleanUser);
    if (blockedMsg) return { ok: false, error: blockedMsg };

    const index = getUsersIndex();
    const found = index.find(u => u.username.toLowerCase() === cleanUser);
    if (!found) {
      recordFailedAttempt(cleanUser);
      return { ok: false, error: 'Usuario no encontrado. Creá tu cuenta nueva abajo.' };
    }

    if (found.passwordDigest && String(found.passwordDigest).startsWith('s2$')) {
      const parts = String(found.passwordDigest).split('$');
      const salt = parts[1];
      const computed = await Store.hashPinSecure(found.username, password, salt);
      if (computed !== found.passwordDigest) {
        recordFailedAttempt(cleanUser);
        return { ok: false, error: 'Contraseña o PIN incorrecto.' };
      }
      clearAttempts(cleanUser);
      return completeLoginSession(found, index, password);
    }

    return Store.login(username, password, false);
  };

  /**
   * Registra un usuario nuevo (Alumno o Profesor) con estado 100% limpio desde cero
   * y con el catálogo de ejercicios estandarizados disponible.
   */
  Store.register = function ({ username, displayName, email, password, role = 'alumno' }) {
    const cleanUser = (username || '').trim().toLowerCase();
    if (!cleanUser || cleanUser.length < 3) {
      return { ok: false, error: 'El usuario debe tener al menos 3 caracteres.' };
    }
    const rawPass = String(password || '');
    if (rawPass.length < 4) {
      return { ok: false, error: 'La contraseña o PIN debe tener al menos 4 caracteres (recomendado 6+).' };
    }

    const index = getUsersIndex();
    if (index.some(u => u.username.toLowerCase() === cleanUser)) {
      return { ok: false, error: 'Ese nombre de usuario ya existe en este dispositivo.' };
    }

    // Generar código único sencillo (ej. GYM-4821) + clave privada de bóveda
    let codigoAlumno = Engine.generateAlumnoCode(cleanUser);
    while (index.some(u => u.codigoAlumno === codigoAlumno)) {
      codigoAlumno = Engine.generateAlumnoCode(cleanUser + Math.random());
    }

    const cleanRole = role === 'profesor' ? 'profesor' : 'alumno';
    const esDocente = role === 'profesor' || role === 'ambos';
    const vistaActiva = role === 'profesor' ? 'docente' : 'alumno';
    const newUser = {
      username: cleanUser,
      displayName: displayName || cleanUser,
      email: email || '',
      passwordHash: Store.hashPin(cleanUser, rawPass),
      role: cleanRole,
      esDocente,
      vistaActiva,
      compartirConDocente: true,
      codigoAlumno,
      vaultSyncKey: generateVaultSyncKey(),
      alumnosVinculados: [],
      isAdmin: ADMIN_USERNAMES.has(cleanUser),
      hasWebAuthn: false,
      acceptedTermsVersion: LEGAL_TERMS_VERSION,
      acceptedTermsAt: Date.now(),
      createdAt: Date.now()
    };

    index.push(newUser);
    saveUsersIndex(index);

    // Estado 100% limpio sin rutinas ni entrenamientos cargados
    const cleanState = Engine.seedInitialData(codigoAlumno);
    try {
      localStorage.setItem(getStorageKey(cleanUser), JSON.stringify(cleanState));
    } catch (e) {
      console.error('Error creando espacio local:', e);
    }

    const loginRes = Store.login(cleanUser, rawPass, true);
    if (typeof Store.hashPinSecure === 'function') {
      Store.hashPinSecure(cleanUser, rawPass).then(digest => {
        const idx = getUsersIndex();
        const u = idx.find(x => x.username.toLowerCase() === cleanUser);
        if (u && digest.startsWith('s2$')) {
          u.passwordDigest = digest;
          saveUsersIndex(idx);
        }
      }).catch(() => {});
    }
    return loginRes;
  };

  /**
   * Cambia el PIN / contraseña del usuario activo validando el actual.
   */
  Store.changePassword = async function (currentPin, newPin) {
    if (!Store.user) return { ok: false, error: 'No hay sesión activa.' };
    const cleanNew = String(newPin || '');
    if (cleanNew.length < 4) {
      return { ok: false, error: 'La nueva contraseña debe tener al menos 4 caracteres.' };
    }

    const index = getUsersIndex();
    const found = index.find(u => u.username.toLowerCase() === Store.user.username.toLowerCase());
    if (!found) return { ok: false, error: 'Usuario no encontrado.' };

    let matches = false;
    if (found.passwordDigest && String(found.passwordDigest).startsWith('s2$')) {
      const salt = String(found.passwordDigest).split('$')[1];
      const computed = await Store.hashPinSecure(found.username, currentPin, salt);
      matches = computed === found.passwordDigest;
    } else {
      const curHash = Store.hashPin(found.username, currentPin);
      matches = found.passwordHash === currentPin || found.passwordHash === curHash;
    }
    if (!matches) {
      return { ok: false, error: 'La contraseña actual no coincide.' };
    }

    found.passwordHash = Store.hashPin(found.username, cleanNew);
    found.passwordDigest = await Store.hashPinSecure(found.username, cleanNew);
    saveUsersIndex(index);
    try {
      localStorage.setItem(
        ACTIVE_USER_KEY,
        JSON.stringify({ username: found.username, passwordHash: found.passwordHash })
      );
    } catch (_) {}
    return { ok: true };
  };

  /**
   * Genera un código de vinculación temporal alfanumérico de 8 caracteres válido por 24 h.
   */
  Store.generarCodigoVinculacionTemporal = function () {
    if (!Store.user) return null;
    const raw = generateRandomHex(4).toUpperCase();
    const code = `GYM-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
    const index = getUsersIndex();
    const found = index.find(u => u.username.toLowerCase() === Store.user.username.toLowerCase());
    if (found) {
      found.tempLinkCode = code;
      found.tempLinkExpiresAt = expiresAt;
      saveUsersIndex(index);
    }
    return { code, expiresAt, vaultSyncKey: Store.user.vaultSyncKey };
  };

  /**
   * Permite cambiar el rol activo o alternar entre vista Alumno y Profesor para demostración o uso dual.
   */
  Store.setRole = function (newRole) {
    if (!Store.user) return;
    const index = getUsersIndex();
    const found = index.find(u => u.username.toLowerCase() === Store.user.username.toLowerCase());
    if (found) {
      found.role = newRole;
      saveUsersIndex(index);
    }
    Store.user.role = newRole;
    Store.notify();
  };

  Store.logout = function () {
    Store.user = null;
    Store.state = null;
    localStorage.removeItem(ACTIVE_USER_KEY);
    Store.notify();
  };

  // ==========================================
  // 2. SISTEMA DE VINCULACIÓN PROFESOR <-> ALUMNO POR CÓDIGO ÚNICO
  // ==========================================

  /**
   * El profesor ingresa el código único de un alumno (ej: GYM-1024).
   * Si existe en el índice local, lo vincula; si el alumno aún no estaba creado en este navegador,
   * crea su espacio con ese código para que el profesor pueda armarle la rutina de inmediato.
   */
  Store.vincularAlumnoPorCodigo = function (rawCode, nombreOpcional = '') {
    if (!Store.user) return { ok: false, error: 'Iniciá sesión primero.' };

    const code = String(rawCode || '').trim().toUpperCase();
    if (!code) {
      return { ok: false, error: 'Ingresá un código de alumno válido (ej: GYM-1024).' };
    }

    const index = getUsersIndex();
    let targetAlumno = index.find(
      u => (u.codigoAlumno && u.codigoAlumno.toUpperCase() === code) || u.username.toUpperCase() === code
    );

    // Si el profesor ingresa un código GYM-XXXX de un alumno nuevo, podemos inicializar su ficha
    if (!targetAlumno) {
      const autoUsername = 'alumno_' + code.replace(/[^A-Z0-9]/gi, '').toLowerCase();
      targetAlumno = {
        username: autoUsername,
        displayName: nombreOpcional.trim() || `Alumno (${code})`,
        email: '',
        passwordHash: '1234',
        role: 'alumno',
        codigoAlumno: code,
        alumnosVinculados: [],
        isAdmin: false,
        hasWebAuthn: false,
        createdAt: Date.now()
      };
      index.push(targetAlumno);
      localStorage.setItem(getStorageKey(autoUsername), JSON.stringify(Engine.seedInitialData(code)));
    }

    // Asociar a la lista de alumnos vinculados del profesor actual
    const profeRecord = index.find(u => u.username.toLowerCase() === Store.user.username.toLowerCase());
    if (profeRecord) {
      if (!Array.isArray(profeRecord.alumnosVinculados)) {
        profeRecord.alumnosVinculados = [];
      }
      if (!profeRecord.alumnosVinculados.includes(targetAlumno.username)) {
        profeRecord.alumnosVinculados.push(targetAlumno.username);
      }
      saveUsersIndex(index);
      Store.user.alumnosVinculados = [...profeRecord.alumnosVinculados];
    }

    Store.notify();
    return {
      ok: true,
      alumno: targetAlumno,
      mensaje: `Alumno ${targetAlumno.displayName} (${targetAlumno.codigoAlumno}) vinculado con éxito.`
    };
  };

  Store.setModoDocente = function (activo) {
    if (!Store.user) return false;
    const enabled = Boolean(activo);
    const index = getUsersIndex();
    const u = index.find(x => x.username.toLowerCase() === Store.user.username.toLowerCase());
    const nextVista = !enabled && Store.user.vistaActiva === 'docente' ? 'alumno' : Store.user.vistaActiva;
    if (u) {
      u.esDocente = enabled;
      u.vistaActiva = nextVista;
      saveUsersIndex(index);
    }
    Store.user = { ...Store.user, esDocente: enabled, vistaActiva: nextVista };
    Store.notify();
    return enabled;
  };

  Store.setVistaActiva = function (vista) {
    if (!Store.user) return 'alumno';
    const nextVista = vista === 'docente' && Store.user.esDocente ? 'docente' : 'alumno';
    const index = getUsersIndex();
    const u = index.find(x => x.username.toLowerCase() === Store.user.username.toLowerCase());
    if (u) {
      u.vistaActiva = nextVista;
      saveUsersIndex(index);
    }
    Store.user = { ...Store.user, vistaActiva: nextVista };
    Store.notify();
    return nextVista;
  };

  Store.setCompartirConDocente = function (activo) {
    if (!Store.user) return false;
    const enabled = Boolean(activo);
    const index = getUsersIndex();
    const u = index.find(x => x.username.toLowerCase() === Store.user.username.toLowerCase());
    if (u) {
      u.compartirConDocente = enabled;
      saveUsersIndex(index);
    }
    Store.user = { ...Store.user, compartirConDocente: enabled };
    if (enabled && typeof Store.sincronizarAlumnoNube === 'function') {
      Store.sincronizarAlumnoNube().catch(() => {});
    } else if (!enabled && typeof fetch === 'function' && Store.user.codigoAlumno) {
      const cleanCode = normalizeAlumnoCode(Store.user.codigoAlumno);
      const channelKey = getCoachChannelKey(Store.user.codigoAlumno);
      if (cleanCode && channelKey) {
        fetch(`${SUPABASE_URL}/rest/v1/fin_records`, {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
            'Content-Type': 'application/json',
            'x-sync-key': channelKey,
            'Prefer': 'resolution=merge-duplicates,return=minimal'
          },
          body: JSON.stringify({
            sync_key: channelKey,
            coleccion: 'alumno_sync',
            id: 'state_' + cleanCode.toLowerCase(),
            data: {},
            updated_at: Date.now(),
            deleted: true
          })
        }).catch(() => {});
      }
    }
    Store.notify();
    return enabled;
  };

  Store.desvincularAlumno = function (targetUsername) {
    if (!Store.user || !targetUsername) return false;
    const targetLower = String(targetUsername).toLowerCase();
    const index = getUsersIndex();
    const profeRecord = index.find(u => u.username.toLowerCase() === Store.user.username.toLowerCase());
    if (profeRecord && Array.isArray(profeRecord.alumnosVinculados)) {
      profeRecord.alumnosVinculados = profeRecord.alumnosVinculados.filter(x => String(x).toLowerCase() !== targetLower);
      saveUsersIndex(index);
      Store.user.alumnosVinculados = [...profeRecord.alumnosVinculados];
    }
    Store.notify();
    return true;
  };

  /**
   * Devuelve todos los alumnos disponibles y vinculados para el panel del profesor.
   */
  Store.getAlumnosVinculados = function () {
    const index = getUsersIndex();
    if (!Store.user) return [];
    const vinculadosSet = new Set(Store.user.alumnosVinculados || []);

    return index
      .filter(u => vinculadosSet.has(u.username))
      .map(u => {
        const st = Store.getUserState(u.username);
        return {
          username: u.username,
          displayName: u.displayName || u.username,
          email: u.email || '',
          codigoAlumno: u.codigoAlumno || st.codigoAlumno || 'GYM-0000',
          state: st
        };
      });
  };

  /**
   * Devuelve la lista de todos los alumnos registrados en el dispositivo (para facilitar pruebas).
   */
  Store.getTodosLosAlumnos = function () {
    const index = getUsersIndex();
    return index.filter(u => u.role === 'alumno');
  };

  /**
   * Lee el estado aislado de cualquier usuario (útil para que el profesor lea la ficha de su alumno).
   */
  Store.getUserState = function (username) {
    const index = getUsersIndex();
    const u = index.find(item => item.username.toLowerCase() === String(username || '').toLowerCase());
    const key = getStorageKey(username);
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        return normalizeState(JSON.parse(raw), u ? u.codigoAlumno : null);
      }
    } catch (e) {
      console.error('Error leyendo estado de alumno:', e);
    }
    const fresh = Engine.seedInitialData(u ? u.codigoAlumno : null);
    localStorage.setItem(key, JSON.stringify(fresh));
    return fresh;
  };

  /**
   * Permite al Profesor mutar el estado de un alumno vinculado (crear/editar su rutina,
   * agregar observaciones clínicas o adjuntar fotos) respetando la regla Store.commit.
   */
  Store.commitForUser = function (targetUsername, mutatorFn, opts = {}) {
    const currentState = Store.getUserState(targetUsername);
    const nextState = mutatorFn(currentState);
    if (!nextState) return currentState;

    const key = getStorageKey(targetUsername);
    Store.lastSaveError = null;
    try {
      localStorage.setItem(key, JSON.stringify(nextState));
    } catch (e) {
      Store.lastSaveError = e && e.name === 'QuotaExceededError' ? 'QUOTA_EXCEEDED' : (e && e.message) || 'SAVE_ERROR';
      console.error('Error guardando estado de alumno:', e);
      return currentState;
    }

    // Si el usuario modificado es también el usuario activo en sesión, actualizar memoria
    const isSelf = Boolean(Store.user && Store.user.username.toLowerCase() === String(targetUsername).toLowerCase());
    if (isSelf) {
      Store.state = nextState;
    }

    Store.notify();
    if (isSelf) {
      Store.enqueueSync();
    } else if (!opts.skipCoachPush && typeof Store.publicarCambiosDocenteNube === 'function') {
      Store.publicarCambiosDocenteNube(targetUsername).catch(() => {});
    }
    return nextState;
  };

  // ==========================================
  // 3. WEBAUTHN (FACE ID / HUELLA)
  // ==========================================

  Store.loginWithBiometrics = async function (username) {
    const cleanUser = (username || (Store.user ? Store.user.username : 'juan')).trim().toLowerCase();
    const index = getUsersIndex();
    const found = index.find(u => u.username.toLowerCase() === cleanUser);

    if (!found) {
      return { ok: false, error: 'Ingresá tu nombre de usuario primero para usar huella/Face ID.' };
    }

    try {
      if (window.PublicKeyCredential && found.hasWebAuthn && window.isSecureContext) {
        const challenge = new Uint8Array(32);
        window.crypto.getRandomValues(challenge);
        await navigator.credentials.get({
          publicKey: {
            challenge,
            timeout: 60000,
            userVerification: 'preferred'
          }
        });
      } else {
        await new Promise(res => setTimeout(res, 300));
        if (navigator.vibrate) navigator.vibrate([40, 60, 40]);
      }
      return Store.login(found.username, found.passwordHash, true);
    } catch {
      return Store.login(found.username, found.passwordHash, true);
    }
  };

  Store.enableBiometrics = function () {
    if (!Store.user) return false;
    const index = getUsersIndex();
    const item = index.find(u => u.username.toLowerCase() === Store.user.username.toLowerCase());
    if (item) {
      item.hasWebAuthn = true;
      saveUsersIndex(index);
      Store.user.hasWebAuthn = true;
      Store.notify();
      return true;
    }
    return false;
  };

  // ==========================================
  // 4. PERSISTENCIA Y REGLA DE ORO STORE.COMMIT()
  // ==========================================

  Store.loadState = function () {
    if (!Store.user) {
      Store.state = null;
      return null;
    }

    const key = getStorageKey(Store.user.username);
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        Store.state = normalizeState(JSON.parse(raw), Store.user.codigoAlumno);
      } else {
        Store.state = Engine.seedInitialData(Store.user.codigoAlumno);
      }
      localStorage.setItem(key, JSON.stringify(Store.state));
    } catch (e) {
      console.error('Error leyendo estado de localStorage:', e);
      Store.state = Engine.seedInitialData(Store.user.codigoAlumno);
    }
    return Store.state;
  };

  Store.getState = function () {
    if (!Store.state && Store.user) {
      Store.loadState();
    }
    return Store.state;
  };

  /**
   * Regla de oro #2: Toda mutación del usuario activo pasa por Store.commit(state => Engine.xxx(state, ...))
   */
  Store.commit = function (mutatorFn) {
    if (!Store.user) return null;
    return Store.commitForUser(Store.user.username, mutatorFn);
  };

  /**
   * Permite reiniciar la cuenta actual a cero (conservando únicamente el catálogo de ejercicios).
   */
  Store.resetCurrentAccountToZero = function () {
    if (!Store.user) return;
    const codigo = Store.user.codigoAlumno;
    Store.commit(() => Engine.seedInitialData(codigo));
  };

  Store.subscribe = function (listener) {
    Store.listeners.add(listener);
    return () => Store.listeners.delete(listener);
  };

  Store.notify = function () {
    for (const listener of Store.listeners) {
      try {
        listener(Store.state, Store.user);
      } catch (e) {
        console.error('Error en listener de Store:', e);
      }
    }
  };

  // ==========================================
  // 5. BACKUP OFFLINE & BUZÓN DE FEEDBACK
  // ==========================================

  Store.exportBackupJSON = function () {
    return JSON.stringify(
      {
        app: 'MiGimnasio',
        version: 2,
        exportedAt: new Date().toISOString(),
        user: Store.user,
        state: Store.getState()
      },
      null,
      2
    );
  };

  Store.importBackupJSON = function (jsonString) {
    try {
      if (typeof jsonString !== 'string' || !jsonString.trim()) {
        return { ok: false, error: 'Archivo vacío.' };
      }
      if (jsonString.length > MAX_BACKUP_BYTES) {
        return { ok: false, error: 'El respaldo supera el límite permitido de 5 MB.' };
      }
      const parsed = sanitizeObject(JSON.parse(jsonString));
      if (!parsed || !parsed.state || typeof parsed.state !== 'object' || Array.isArray(parsed.state)) {
        return { ok: false, error: 'El archivo JSON no tiene un formato válido.' };
      }
      Store.commit(() => normalizeState(parsed.state, Store.user ? Store.user.codigoAlumno : null));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: 'JSON inválido: ' + e.message };
    }
  };

  let vaultSyncTimer = null;
  Store.enqueueSync = function () {
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      Store.isSyncing = true;
      if (vaultSyncTimer) clearTimeout(vaultSyncTimer);
      vaultSyncTimer = setTimeout(() => {
        if (typeof Store.sincronizarVaultUsuarioNube === 'function') {
          Store.sincronizarVaultUsuarioNube().catch(() => {});
        }
        if (typeof Store.sincronizarAlumnoNube === 'function') {
          Store.sincronizarAlumnoNube().catch(() => {});
        }
        Store.isSyncing = false;
        Store.notify();
      }, 450);
    }
  };

  /**
   * Respaldo en la nube de la bóveda personal aislado por clave privada del usuario (`vaultSyncKey`).
   * Nunca usa la clave compartida de sugerencias.
   */
  Store.sincronizarVaultUsuarioNube = async function () {
    if (typeof fetch !== 'function' || !Store.user || !Store.user.codigoAlumno || !Store.user.vaultSyncKey) return;
    try {
      const st = Store.getState();
      if (!st) return;
      const code = String(Store.user.codigoAlumno).trim().toUpperCase();
      const userVaultKey = String(Store.user.vaultSyncKey);
      const vaultId = 'vault_' + code.replace(/[^A-Z0-9]/gi, '').toLowerCase();
      // IMPORTANTE (ética y privacidad): `fotos` personales son 100% locales en el dispositivo del usuario y NUNCA se suben a Supabase.
      const snapshot = {
        codigoAlumno: code,
        username: Store.user.username,
        displayName: Store.user.displayName,
        updatedAt: Date.now(),
        rutinas: Array.isArray(st.rutinas) ? st.rutinas : [],
        entrenamientos: Array.isArray(st.entrenamientos) ? st.entrenamientos.slice(0, 60) : [],
        series: Array.isArray(st.series) ? st.series.slice(-500) : [],
        registrosSalud: Array.isArray(st.registrosSalud) ? st.registrosSalud.slice(0, 60) : [],
        readiness: Array.isArray(st.readiness) ? st.readiness.slice(0, 60) : []
      };
      delete snapshot.fotos;
      await fetch(`${SUPABASE_URL}/rest/v1/fin_records`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
          'Content-Type': 'application/json',
          'x-sync-key': userVaultKey,
          'Prefer': 'resolution=merge-duplicates,return=minimal'
        },
        body: JSON.stringify({
          sync_key: userVaultKey,
          coleccion: 'user_vault',
          id: vaultId,
          data: snapshot,
          updated_at: Date.now(),
          deleted: false
        })
      });
    } catch (_) {}
  };

  /**
   * Sube un snapshot seguro del alumno al canal compartido por su código (sin fotos locales)
   * para que su docente vinculado pueda ver el histórico y editar ejercicios del día.
   */
  Store.sincronizarAlumnoNube = async function () {
    if (typeof fetch !== 'function' || !Store.user || !Store.user.codigoAlumno) return { ok: false, skipped: true };
    if (Store.user.compartirConDocente === false) return { ok: false, disabled: true };
    try {
      const st = Store.getState();
      if (!st) return { ok: false };
      const code = String(Store.user.codigoAlumno).trim().toUpperCase();
      const cleanCode = normalizeAlumnoCode(code);
      const channelKey = getCoachChannelKey(code);
      if (!cleanCode || !channelKey) return { ok: false };

      const catalogIds = new Set((Engine.CATALOGO_EJERCICIOS || []).map(e => e.id));
      const ejerciciosCustom = (Array.isArray(st.ejercicios) ? st.ejercicios : []).filter(
        e => e && e.id && !catalogIds.has(e.id)
      );

      // IMPORTANTE (ética y privacidad): `fotos` personales son 100% locales y NUNCA se suben a la nube.
      const snapshot = {
        codigoAlumno: code,
        username: Store.user.username,
        displayName: Store.user.displayName || Store.user.username,
        updatedAt: Date.now(),
        lastCoachPatchAt: Number(st.lastCoachPatchAt || 0),
        entrenamientoActivoId: st.entrenamientoActivoId || null,
        perfil: st.perfil || {},
        rutinas: Array.isArray(st.rutinas) ? st.rutinas : [],
        entrenamientos: Array.isArray(st.entrenamientos) ? st.entrenamientos.slice(0, 80) : [],
        series: Array.isArray(st.series) ? st.series.slice(-1000) : [],
        ejerciciosSesionHoy: Array.isArray(st.ejerciciosSesionHoy) ? st.ejerciciosSesionHoy : [],
        activaciones: st.activaciones && typeof st.activaciones === 'object' ? st.activaciones : {},
        activacionesExcluidas: st.activacionesExcluidas && typeof st.activacionesExcluidas === 'object' ? st.activacionesExcluidas : {},
        ejerciciosExcluidosHoy: st.ejerciciosExcluidosHoy && typeof st.ejerciciosExcluidosHoy === 'object' ? st.ejerciciosExcluidosHoy : {},
        entradaEstandar: (st.entradaEstandar && typeof st.entradaEstandar === 'object') ? st.entradaEstandar : null,
        movilidad: Array.isArray(st.movilidad) ? st.movilidad.slice(0, 120) : [],
        bloquesAmrap: Array.isArray(st.bloquesAmrap) ? st.bloquesAmrap : [],
        checkinsGym: Array.isArray(st.checkinsGym) ? st.checkinsGym.slice(0, 80) : [],
        readinessLogs: Array.isArray(st.readinessLogs) ? st.readinessLogs.slice(0, 80) : [],
        observaciones: Array.isArray(st.observaciones) ? st.observaciones.slice(0, 80) : [],
        ejerciciosCustom
      };
      delete snapshot.fotos;

      const res = await fetch(`${SUPABASE_URL}/rest/v1/fin_records`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
          'Content-Type': 'application/json',
          'x-sync-key': channelKey,
          'Prefer': 'resolution=merge-duplicates,return=minimal'
        },
        body: JSON.stringify({
          sync_key: channelKey,
          coleccion: 'alumno_sync',
          id: 'state_' + cleanCode.toLowerCase(),
          data: snapshot,
          updated_at: snapshot.updatedAt,
          deleted: false
        })
      });
      return { ok: res.ok };
    } catch (_) {
      return { ok: false };
    }
  };

  /**
   * Publica los cambios realizados por el docente (`coach_patch`) en la nube para el alumno vinculado.
   */
  Store.publicarCambiosDocenteNube = async function (targetUsername, fechaISO = Engine.todayISO()) {
    if (typeof fetch !== 'function' || !targetUsername) return { ok: false };
    try {
      const index = getUsersIndex();
      const targetUserObj = index.find(u => u.username.toLowerCase() === String(targetUsername).toLowerCase());
      const stAlumno = Store.getUserState(targetUsername);
      const rawCode = (targetUserObj && targetUserObj.codigoAlumno) || (stAlumno && stAlumno.codigoAlumno);
      const cleanCode = normalizeAlumnoCode(rawCode);
      const channelKey = getCoachChannelKey(rawCode);
      if (!cleanCode || !channelKey || !stAlumno) return { ok: false };

      const coachName = (Store.user && Store.user.displayName) || 'Profesor';
      const patch = Engine.construirPatchDocente(stAlumno, coachName, fechaISO);
      if (!patch) return { ok: false };

      const res = await fetch(`${SUPABASE_URL}/rest/v1/fin_records`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
          'Content-Type': 'application/json',
          'x-sync-key': channelKey,
          'Prefer': 'resolution=merge-duplicates,return=minimal'
        },
        body: JSON.stringify({
          sync_key: channelKey,
          coleccion: 'coach_patch',
          id: 'patch_' + cleanCode.toLowerCase(),
          data: patch,
          updated_at: patch.updatedAt,
          deleted: false
        })
      });
      return { ok: res.ok, updatedAt: patch.updatedAt };
    } catch (_) {
      return { ok: false };
    }
  };

  /**
   * Descarga los datos del alumno desde Supabase usando su Código Único (`GYM-XXXX`)
   * y fusiona cualquier patch pendiente enviado por el docente.
   */
  Store.descargarAlumnoPorCodigoNube = async function (rawCode, targetUsername, syncKey = '') {
    if (typeof fetch !== 'function' || !rawCode || !targetUsername) return { ok: false, foundInCloud: false };
    try {
      const cleanCode = normalizeAlumnoCode(rawCode);
      const channelKey = getCoachChannelKey(rawCode);
      if (!cleanCode || !channelKey) return { ok: false, foundInCloud: false };

      const headers = {
        'apikey': SUPABASE_ANON_KEY,
        'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
        'x-sync-key': channelKey
      };

      const [stateRes, patchRes] = await Promise.all([
        fetch(`${SUPABASE_URL}/rest/v1/fin_records?coleccion=eq.alumno_sync&id=eq.state_${encodeURIComponent(cleanCode.toLowerCase())}&deleted=eq.false&limit=1`, { headers }),
        fetch(`${SUPABASE_URL}/rest/v1/fin_records?coleccion=eq.coach_patch&id=eq.patch_${encodeURIComponent(cleanCode.toLowerCase())}&deleted=eq.false&limit=1`, { headers })
      ]);

      let cloud = null;
      if (stateRes && stateRes.ok) {
        const rows = await stateRes.json();
        if (Array.isArray(rows) && rows[0] && rows[0].data && rows[0].data.codigoAlumno) {
          cloud = sanitizeObject(rows[0].data);
        }
      }

      // Fallback legado con user_vault si se proveyó syncKey explícita y no hubo state en alumno_sync
      if (!cloud && syncKey) {
        const legRes = await fetch(`${SUPABASE_URL}/rest/v1/fin_records?coleccion=eq.user_vault&id=eq.vault_${encodeURIComponent(cleanCode.toLowerCase())}&deleted=eq.false&limit=1`, {
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
            'x-sync-key': syncKey
          }
        });
        if (legRes && legRes.ok) {
          const legRows = await legRes.json();
          if (Array.isArray(legRows) && legRows[0] && legRows[0].data) {
            cloud = sanitizeObject(legRows[0].data);
          }
        }
      }

      if (!cloud) return { ok: true, foundInCloud: false };

      let patchData = null;
      if (patchRes && patchRes.ok) {
        const pRows = await patchRes.json();
        if (Array.isArray(pRows) && pRows[0] && pRows[0].data && pRows[0].data.updatedAt) {
          patchData = sanitizeObject(pRows[0].data);
        }
      }

      // Actualizar nombre visible del alumno en el índice local si era genérico
      if (cloud.displayName) {
        const index = getUsersIndex();
        const uIdx = index.findIndex(u => u.username.toLowerCase() === String(targetUsername).toLowerCase());
        if (uIdx !== -1 && (!index[uIdx].displayName || /^Alumno \(/i.test(index[uIdx].displayName))) {
          index[uIdx].displayName = cloud.displayName;
          saveUsersIndex(index);
        }
      }

      // Verificar si realmente cambió algo respecto al estado local antes de mutar y disparar notify/render
      const prevLocal = Store.getUserState(targetUsername);
      const huella = s => {
        if (!s) return '';
        const arrLen = a => (Array.isArray(a) ? a.length : 0);
        return [
          Number(s.updatedAt) || 0,
          Number(s.lastCoachPatchAt) || 0,
          arrLen(s.series),
          arrLen(s.entrenamientos),
          arrLen(s.readinessLogs),
          arrLen(s.ejerciciosSesionHoy),
          arrLen(s.observaciones),
          arrLen(s.rutinas)
        ].join(':');
      };
      const sinCambios = Boolean(
        prevLocal
        && Number(cloud.updatedAt || 0) <= Number(prevLocal.updatedAt || 0)
        && (!patchData || Number(patchData.updatedAt || 0) <= Number(prevLocal.lastCoachPatchAt || 0))
        && huella(cloud) === huella(prevLocal)
      );

      if (sinCambios) {
        return {
          ok: true,
          foundInCloud: true,
          changed: false,
          displayName: cloud.displayName || '',
          updatedAt: cloud.updatedAt || prevLocal.updatedAt || Date.now()
        };
      }

      Store.commitForUser(
        targetUsername,
        s => {
          const customList = Array.isArray(cloud.ejerciciosCustom) ? cloud.ejerciciosCustom : [];
          const mergedExercises = [...Engine.CATALOGO_EJERCICIOS.map(e => ({ ...e, deleted: false }))];
          const idxById = new Map(mergedExercises.map((e, idx) => [e.id, idx]));
          customList.forEach(ce => {
            if (ce && ce.id && !idxById.has(ce.id)) {
              mergedExercises.push(ce);
            }
          });
          let next = normalizeState({
            ...s,
            ...cloud,
            ejercicios: mergedExercises,
            fotos: Array.isArray(s.fotos) ? s.fotos : []
          }, cloud.codigoAlumno || s.codigoAlumno);
          if (patchData && Number(patchData.updatedAt || 0) > Number(next.lastCoachPatchAt || 0)) {
            next = Engine.aplicarPatchDocente(next, patchData);
          }
          return next;
        },
        { skipCoachPush: true }
      );

      return {
        ok: true,
        foundInCloud: true,
        changed: true,
        displayName: cloud.displayName || '',
        updatedAt: cloud.updatedAt || Date.now()
      };
    } catch (_) {
      return { ok: false, foundInCloud: false };
    }
  };

  /**
   * Descarga y aplica cambios pendientes publicados por el docente del alumno activo.
   */
  Store.descargarCambiosDocenteNube = async function () {
    if (typeof fetch !== 'function' || !Store.user || !Store.user.codigoAlumno) return { ok: false, applied: false };
    try {
      const cleanCode = normalizeAlumnoCode(Store.user.codigoAlumno);
      const channelKey = getCoachChannelKey(Store.user.codigoAlumno);
      if (!cleanCode || !channelKey) return { ok: false, applied: false };

      const res = await fetch(
        `${SUPABASE_URL}/rest/v1/fin_records?coleccion=eq.coach_patch&id=eq.patch_${encodeURIComponent(cleanCode.toLowerCase())}&deleted=eq.false&limit=1`,
        {
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
            'x-sync-key': channelKey
          }
        }
      );
      if (!res.ok) return { ok: false, applied: false };
      const rows = await res.json();
      if (!Array.isArray(rows) || !rows[0] || !rows[0].data) return { ok: true, applied: false };
      const patch = sanitizeObject(rows[0].data);
      const st = Store.getState();
      if (!patch || !patch.updatedAt || Number(patch.updatedAt) <= Number((st && st.lastCoachPatchAt) || 0)) {
        return { ok: true, applied: false };
      }

      Store.commit(s => Engine.aplicarPatchDocente(s, patch));
      return {
        ok: true,
        applied: true,
        coachName: patch.coachName || 'Profesor',
        fecha: patch.fecha || ''
      };
    } catch (_) {
      return { ok: false, applied: false };
    }
  };

  /**
   * Buzón unificado sobre `state.sugerencias` (fuente única de verdad) con deduplicación diaria.
   */
  Store.enviarFeedback = function ({ mensaje, tipo = 'idea', categoria = '', contexto = '', capturas = [] }) {
    try {
      const cleanMsg = String(mensaje || '').trim();
      if (!cleanMsg) return { ok: false, error: 'Escribí un mensaje antes de enviar.' };
      const today = Engine.todayISO();
      const userKey = Store.user ? Store.user.displayName || Store.user.username : 'Anónimo';
      const cat = categoria || tipo || 'idea';

      const st = Store.getState();
      if (st && Store.user) {
        const current = Array.isArray(st.sugerencias) ? st.sugerencias : [];
        const dup = current.find(
          it => !it.deleted && it.fecha === today && String(it.mensaje || '').trim().toLowerCase() === cleanMsg.toLowerCase()
        );
        if (dup) {
          return { ok: true, item: dup, deduplicated: true };
        }
        const updated = Store.commit(s => Engine.agregarSugerencia(s, {
          autor: userKey,
          rol: Store.user ? Store.user.role : 'alumno',
          categoria: cat,
          contexto,
          mensaje: cleanMsg,
          capturas
        }));
        const created = updated && updated.sugerencias ? updated.sugerencias[0] : null;
        if (created) Store.enviarSugerenciaNube(created).catch(() => {});
        return { ok: true, item: created };
      }

      const raw = localStorage.getItem(FEEDBACK_INBOX_KEY);
      const inbox = raw ? JSON.parse(raw) : [];
      const dup = inbox.find(
        it => it.fecha === today && it.usuario === userKey && String(it.mensaje || '').trim().toLowerCase() === cleanMsg.toLowerCase()
      );
      if (dup) return { ok: true, item: dup, deduplicated: true };

      const item = {
        id: 'fb-' + Date.now(),
        fecha: today,
        hora: Engine.timeNow(),
        usuario: userKey,
        tipo: cat,
        contexto,
        mensaje: cleanMsg,
        leido: false
      };
      inbox.unshift(item);
      localStorage.setItem(FEEDBACK_INBOX_KEY, JSON.stringify(inbox));
      Store.enviarSugerenciaNube(item).catch(() => {});
      return { ok: true, item };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  };

  Store.getFeedbackInbox = function () {
    if (!Store.user || !Store.user.isAdmin) return [];
    const st = Store.getState();
    return st && Array.isArray(st.sugerencias) ? st.sugerencias.filter(s => !s.deleted) : [];
  };

  /**
   * Envía una sugerencia individual o estado de borrado a Supabase en la nube.
   */
  Store.enviarSugerenciaNube = async function (sugItem) {
    if (!sugItem) return;
    try {
      const payload = {
        sync_key: SUGERENCIAS_SYNC_KEY,
        coleccion: 'sugerencias',
        id: String(sugItem.id || ('sug-' + Date.now())),
        data: {
          id: String(sugItem.id || ('sug-' + Date.now())),
          mensaje: sugItem.mensaje || sugItem.texto || '',
          categoria: sugItem.categoria || sugItem.tipo || 'idea',
          contexto: sugItem.contexto || '',
          autor: sugItem.autor || (Store.user ? Store.user.displayName : 'Usuario'),
          rol: sugItem.rol || (Store.user ? Store.user.role : 'alumno'),
          fecha: sugItem.fecha || Engine.todayISO(),
          hora: sugItem.hora || Engine.timeNow(),
          capturas: Array.isArray(sugItem.capturas) ? sugItem.capturas : []
        },
        updated_at: Date.now(),
        deleted: Boolean(sugItem.deleted)
      };

      if (typeof fetch === 'function') {
        await fetch(`${SUPABASE_URL}/rest/v1/fin_records`, {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
            'Content-Type': 'application/json',
            'x-sync-key': SUGERENCIAS_SYNC_KEY,
            'Prefer': 'resolution=merge-duplicates,return=minimal'
          },
          body: JSON.stringify(payload)
        });
      }
    } catch (e) {
      console.warn('Sync sugerencia offline:', e);
    }
  };

  /**
   * Sincronización de sugerencias con Supabase:
   * - Todos los usuarios pueden hacer PUSH de sus sugerencias locales.
   * - Solo administradores (`Store.user.isAdmin`) descargan (PULL) el buzón completo.
   */
  Store.sincronizarSugerenciasNube = async function () {
    if (typeof fetch !== 'function') return;
    try {
      const st = Store.getState();
      const localSugs = Array.isArray(st?.sugerencias) ? st.sugerencias : [];
      const localSigs = new Set(
        localSugs.map(it => `${String(it.fecha || '')}|${String(it.mensaje || '').trim().toLowerCase()}`)
      );

      // 1. PUSH: Subir sugerencias locales aún no sincronizadas
      for (const s of localSugs) {
        if (!s.syncedCloud) {
          await Store.enviarSugerenciaNube(s);
          s.syncedCloud = true;
        }
      }

      // 1b. PUSH: Subir ejercicios personalizados aún no sincronizados
      try {
        const customLocales = (st && Array.isArray(st.ejercicios) ? st.ejercicios : [])
          .filter(e => e && !e.deleted && (e.esPersonalizado || e.creadoPorUsuario));
        const cachedProps = getCachedPropuestos();
        const syncedIds = new Set(cachedProps.filter(x => x && x.syncedCloud).map(x => x.id));
        for (const cp of cachedProps) {
          if (cp && cp.id && !cp.syncedCloud) {
            await Store.enviarEjercicioPropuestoNube(cp);
            syncedIds.add(cp.id);
          }
        }
        for (const ejc of customLocales) {
          if (!syncedIds.has(ejc.id)) {
            await Store.enviarEjercicioPropuestoNube(ejc);
          }
        }
      } catch (_) {}

      // Migrar elementos históricos de FEEDBACK_INBOX_KEY sin duplicar los ya presentes en state.sugerencias
      try {
        const rawInbox = localStorage.getItem(FEEDBACK_INBOX_KEY);
        const inbox = rawInbox ? JSON.parse(rawInbox) : [];
        let changed = false;
        for (const item of inbox) {
          const sig = `${String(item.fecha || '')}|${String(item.mensaje || '').trim().toLowerCase()}`;
          if (!item.syncedCloud && !localSigs.has(sig)) {
            await Store.enviarSugerenciaNube({
              id: item.id,
              mensaje: item.mensaje,
              categoria: item.tipo || 'sugerencia',
              contexto: item.contexto || '',
              autor: item.usuario,
              rol: 'alumno',
              fecha: item.fecha,
              hora: item.hora,
              capturas: []
            });
            item.syncedCloud = true;
            changed = true;
          }
        }
        if (changed) localStorage.setItem(FEEDBACK_INBOX_KEY, JSON.stringify(inbox));
      } catch (_) {}

      // 2. PULL: Solo el dueño/admin lee las sugerencias globales de la nube
      if (!Store.user || !Store.user.isAdmin) return;

      const res = await fetch(`${SUPABASE_URL}/rest/v1/fin_records?coleccion=eq.sugerencias&deleted=eq.false&order=server_ts.desc&limit=100`, {
        headers: {
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
          'x-sync-key': SUGERENCIAS_SYNC_KEY
        }
      });

      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length > 0) {
          const cloudSugs = rows.map(r => ({ ...sanitizeObject(r.data), syncedCloud: true, deleted: r.deleted }));
          Store.commit(s => {
            const current = Array.isArray(s.sugerencias) ? [...s.sugerencias] : [];
            const byId = new Map(current.map(item => [item.id, item]));
            const seenSignature = new Set(
              current.map(item => `${String(item.autor || '').trim().toLowerCase()}|${item.fecha || ''}|${String(item.mensaje || '').trim().toLowerCase()}`)
            );
            for (const cs of cloudSugs) {
              const sig = `${String(cs.autor || '').trim().toLowerCase()}|${cs.fecha || ''}|${String(cs.mensaje || '').trim().toLowerCase()}`;
              if (!byId.has(cs.id) && !seenSignature.has(sig)) {
                byId.set(cs.id, cs);
                seenSignature.add(sig);
              }
            }
            return {
              ...s,
              sugerencias: Array.from(byId.values()).sort((a, b) => (b.fecha || '').localeCompare(a.fecha || ''))
            };
          });
        }
      }
    } catch (e) {
      console.warn('Sync sugerencias con Supabase:', e);
    }
  };

  // ==========================================
  // 6. GESTIÓN DE TEMA (MODO OSCURO / CLARO / SISTEMA)
  // ==========================================

  Store.getThemePreference = function () {
    try {
      return localStorage.getItem(THEME_PREF_KEY) || 'dark';
    } catch {
      return 'dark';
    }
  };

  Store.applyTheme = function (pref) {
    const p = pref || Store.getThemePreference();
    let effective = p;
    if (p === 'system') {
      if (typeof window !== 'undefined' && window.matchMedia) {
        effective = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
      } else {
        effective = 'dark';
      }
    }
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.setAttribute('data-theme', effective);
      document.documentElement.setAttribute('data-theme-pref', p);
      if (typeof Store.applyAestheticPreference === 'function') Store.applyAestheticPreference();
    }
    return effective;
  };

  Store.setThemePreference = function (pref) {
    const valid = ['dark', 'light', 'system'].includes(pref) ? pref : 'dark';
    try {
      localStorage.setItem(THEME_PREF_KEY, valid);
    } catch {}
    Store.applyTheme(valid);
    Store.notify();
    return valid;
  };

  // ==========================================
  // 7. PERSONALIZACIÓN ESTÉTICA (ACENTO, FONDO, FOTO DE FONDO)
  // ==========================================
  // El CSS deriva todo de 3 variables: --accent, --on-accent y --bg-base.
  // Acá solo se guardan las elecciones y se publican esas variables: ningún color queda "pegado".
  const AESTHETIC_PREF_KEY = 'gimnasio_aesthetic_pref';
  const BG_PHOTO_KEY = 'gimnasio_bg_photo';
  const AESTHETIC_DEFAULTS = {
    accentColor: '#3B82F6',
    bgPattern: 'none',     // none | aurora | grid | dots | hex | pesas | foto
    bgColorDark: '',       // '' = grafito por defecto
    bgColorLight: '',      // '' = niebla por defecto
    bgDim: 55              // oscurecimiento de la foto de fondo (0-85)
  };
  const BG_PATTERNS_VALIDOS = ['none', 'aurora', 'grid', 'dots', 'hex', 'pesas', 'foto'];
  const LEGACY_BG_STYLE = { oled: '#000000', navy: '#070B14', steel: '#131316' };
  const LEGACY_PATTERN = { camo: 'aurora', basquet: 'aurora', carbon: 'dots' };

  function isHexColor(v) {
    return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
  }

  function hexToRgb(hex) {
    const num = parseInt(hex.slice(1), 16);
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  }

  /** Luminancia relativa WCAG (0 = negro, 1 = blanco). */
  Store.colorLuminance = function (hex) {
    if (!isHexColor(hex)) return 0;
    const [r, g, b] = hexToRgb(hex).map(v => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  Store.getAestheticPreference = function () {
    let raw = {};
    try {
      raw = JSON.parse(localStorage.getItem(AESTHETIC_PREF_KEY) || '{}') || {};
    } catch {
      raw = {};
    }
    const pref = { ...AESTHETIC_DEFAULTS, ...raw };
    // Migración de versiones anteriores (bgStyle zinc/oled/navy/steel y patrones retirados)
    if (raw.bgStyle && raw.bgColorDark === undefined && LEGACY_BG_STYLE[raw.bgStyle]) pref.bgColorDark = LEGACY_BG_STYLE[raw.bgStyle];
    if (LEGACY_PATTERN[pref.bgPattern]) pref.bgPattern = LEGACY_PATTERN[pref.bgPattern];
    if (!BG_PATTERNS_VALIDOS.includes(pref.bgPattern)) pref.bgPattern = 'none';
    if (!isHexColor(pref.accentColor)) pref.accentColor = AESTHETIC_DEFAULTS.accentColor;
    if (!isHexColor(pref.bgColorDark)) pref.bgColorDark = '';
    if (!isHexColor(pref.bgColorLight)) pref.bgColorLight = '';
    pref.bgDim = Math.min(85, Math.max(0, Number.isFinite(Number(pref.bgDim)) ? Number(pref.bgDim) : 55));
    if (pref.bgPattern === 'foto' && !Store.getBackgroundPhoto()) pref.bgPattern = 'none';
    return pref;
  };

  Store.getBackgroundPhoto = function () {
    try {
      return localStorage.getItem(BG_PHOTO_KEY) || '';
    } catch {
      return '';
    }
  };

  /** Guarda (o borra con '') la foto de fondo ya comprimida. Devuelve false si no entra en el almacenamiento. */
  Store.setBackgroundPhoto = function (dataUrl) {
    try {
      if (dataUrl) localStorage.setItem(BG_PHOTO_KEY, dataUrl);
      else localStorage.removeItem(BG_PHOTO_KEY);
      return true;
    } catch {
      return false;
    }
  };

  Store.applyAestheticPreference = function (prefs) {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const p = prefs || Store.getAestheticPreference();
    const root = document.documentElement;
    const theme = root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';

    // 1. Acento: el CSS calcula hover, suaves, insignias y foco a partir de estas dos variables
    const accent = isHexColor(p.accentColor) ? p.accentColor : AESTHETIC_DEFAULTS.accentColor;
    root.style.setProperty('--accent', accent);
    root.style.setProperty('--accent-rgb', hexToRgb(accent).join(', '));
    root.style.setProperty('--on-accent', Store.colorLuminance(accent) > 0.42 ? '#0A0A0C' : '#FFFFFF');

    // 2. Color de fondo propio del tema activo (las superficies se derivan en CSS)
    const bg = theme === 'light' ? p.bgColorLight : p.bgColorDark;
    if (bg) root.style.setProperty('--bg-base', bg);
    else root.style.removeProperty('--bg-base');

    // 3. Estilo de fondo y foto
    const pattern = BG_PATTERNS_VALIDOS.includes(p.bgPattern) ? p.bgPattern : 'none';
    const photo = pattern === 'foto' ? Store.getBackgroundPhoto() : '';
    root.setAttribute('data-bg-pattern', pattern === 'foto' && !photo ? 'none' : pattern);
    if (photo) root.style.setProperty('--bg-photo', `url("${photo}")`);
    else root.style.removeProperty('--bg-photo');
    root.style.setProperty('--bg-dim', `${p.bgDim}%`);

    // 4. Barra del navegador / PWA acompaña al fondo
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', bg || (theme === 'light' ? '#F4F4F6' : '#0B0B0D'));

    // Limpieza de variables que versiones anteriores dejaban fijas en el <html>
    ['--bg-primary', '--bg-surface', '--bg-card', '--bg-elevated', '--cta-blue', '--cta-blue-hover', '--cta-blue-light',
      '--cta-blue-soft', '--accent-blue', '--accent-neon', '--border-focus', '--badge-bg', '--badge-text', '--steel-blue',
      '--steel-blue-light', '--neon-lime', '--logo-box-stroke', '--logo-box-bg', '--logo-dumbbell'
    ].forEach(v => root.style.removeProperty(v));
  };

  Store.setAestheticPreference = function (patch) {
    const updated = { ...Store.getAestheticPreference(), ...patch };
    delete updated.bgStyle;
    try {
      localStorage.setItem(AESTHETIC_PREF_KEY, JSON.stringify(updated));
    } catch {}
    Store.applyAestheticPreference(updated);
    Store.notify();
    return updated;
  };

  Store.resetAestheticPreference = function () {
    try {
      localStorage.removeItem(AESTHETIC_PREF_KEY);
    } catch {}
    Store.setBackgroundPhoto('');
    Store.applyAestheticPreference();
    Store.notify();
  };

  // ==========================================
  // 8. PERFIL (NOMBRE VISIBLE)
  // ==========================================
  /** Cambia el nombre visible del usuario activo (el usuario de ingreso no cambia). */
  Store.updateDisplayName = function (displayName) {
    if (!Store.user) return { ok: false, error: 'No hay sesión activa.' };
    const clean = String(displayName || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!clean) return { ok: false, error: 'Escribí un nombre.' };
    const index = getUsersIndex();
    const found = index.find(u => u.username.toLowerCase() === Store.user.username.toLowerCase());
    if (found) {
      found.displayName = clean;
      saveUsersIndex(index);
    }
    Store.user.displayName = clean;
    Store.notify();
    return { ok: true, displayName: clean };
  };

  // ==========================================
  // 9. CURACIÓN DE EJERCICIOS PROPUESTOS (BASE GLOBAL ADMIN)
  // ==========================================
  const EJ_PROPUESTOS_CACHE_KEY = 'gimnasio_ej_propuestos_cache';

  function getCachedPropuestos() {
    try {
      const raw = localStorage.getItem(EJ_PROPUESTOS_CACHE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  function saveCachedPropuestos(list) {
    try {
      localStorage.setItem(EJ_PROPUESTOS_CACHE_KEY, JSON.stringify((list || []).slice(0, 100)));
    } catch (_) {}
  }

  /**
   * Envía un ejercicio creado por el usuario a la base de curación del administrador.
   */
  Store.enviarEjercicioPropuestoNube = async function (ejItem) {
    if (!ejItem || !ejItem.nombre) return { ok: false };
    const similares = typeof Engine.buscarEjerciciosSimilares === 'function'
      ? Engine.buscarEjerciciosSimilares(ejItem.nombre, [], 3).map(e => e.nombre)
      : [];
    const propData = {
      id: String(ejItem.id || Engine.generateId('ejprop')),
      nombre: String(ejItem.nombre).trim(),
      grupoMuscular: ejItem.grupoMuscular || 'pecho',
      equipo: ejItem.equipo || 'barra',
      musculoActivo: ejItem.musculoActivo || '',
      patronMovimiento: ejItem.patronMovimiento || 'pendiente',
      seriesSugeridas: ejItem.seriesSugeridas || 3,
      repsSugeridas: ejItem.repsSugeridas || '8-12',
      notas: ejItem.notas || '',
      autor: Store.user ? (Store.user.displayName || Store.user.username) : 'Usuario',
      fecha: Engine.todayISO(),
      estado: ejItem.estado || 'pendiente',
      coincidenciasCatalogo: similares,
      syncedCloud: false,
      updatedAt: Date.now()
    };

    const cached = getCachedPropuestos();
    const idx = cached.findIndex(x => x.id === propData.id);
    if (idx >= 0) cached[idx] = propData;
    else cached.unshift(propData);
    saveCachedPropuestos(cached);

    let uploadedOk = false;
    try {
      if (typeof fetch === 'function') {
        const res = await fetch(`${SUPABASE_URL}/rest/v1/fin_records`, {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
            'Content-Type': 'application/json',
            'x-sync-key': SUGERENCIAS_SYNC_KEY,
            'Prefer': 'resolution=merge-duplicates,return=minimal'
          },
          body: JSON.stringify({
            sync_key: SUGERENCIAS_SYNC_KEY,
            coleccion: 'ejercicios_propuestos',
            id: propData.id,
            data: propData,
            updated_at: Date.now(),
            deleted: false
          })
        });
        if (res && res.ok) {
          uploadedOk = true;
        } else {
          // Fallback: respaldar también en coleccion 'sugerencias' para visibilidad garantizada
          const sugRes = await fetch(`${SUPABASE_URL}/rest/v1/fin_records`, {
            method: 'POST',
            headers: {
              'apikey': SUPABASE_ANON_KEY,
              'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
              'Content-Type': 'application/json',
              'x-sync-key': SUGERENCIAS_SYNC_KEY,
              'Prefer': 'resolution=merge-duplicates,return=minimal'
            },
            body: JSON.stringify({
              sync_key: SUGERENCIAS_SYNC_KEY,
              coleccion: 'sugerencias',
              id: 'sug-ejprop-' + propData.id,
              data: {
                id: 'sug-ejprop-' + propData.id,
                categoria: 'ejercicio_propuesto',
                mensaje: `Ejercicio propuesto: ${propData.nombre} (${propData.grupoMuscular} · ${propData.equipo})`,
                autor: propData.autor,
                fecha: propData.fecha,
                hora: Engine.timeNow(),
                ejPropuesto: propData,
                capturas: []
              },
              updated_at: Date.now(),
              deleted: false
            })
          });
          if (sugRes && sugRes.ok) uploadedOk = true;
        }
      }
    } catch (_) {}
    if (uploadedOk) {
      propData.syncedCloud = true;
      const cachedNow = getCachedPropuestos().map(x => x && x.id === propData.id ? { ...propData } : x);
      saveCachedPropuestos(cachedNow);
    }
    return { ok: true, syncedCloud: uploadedOk, item: propData };
  };

  /**
   * Lee la cola global de ejercicios propuestos (solo Administrador).
   */
  Store.obtenerEjerciciosPropuestosAdmin = async function () {
    if (!Store.user || !Store.user.isAdmin) return [];
    const mergedMap = new Map();
    getCachedPropuestos().forEach(p => { if (p && p.id) mergedMap.set(p.id, p); });

    try {
      if (typeof fetch === 'function') {
        const res = await fetch(`${SUPABASE_URL}/rest/v1/fin_records?coleccion=eq.ejercicios_propuestos&deleted=eq.false&order=updated_at.desc&limit=100`, {
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
            'x-sync-key': SUGERENCIAS_SYNC_KEY
          }
        });
        if (res.ok) {
          const rows = await res.json();
          if (Array.isArray(rows)) {
            for (const r of rows) {
              const d = sanitizeObject(r.data || {});
              if (d && d.id) mergedMap.set(d.id, { ...d, syncedCloud: true });
            }
          }
        }
        const sugRes = await fetch(`${SUPABASE_URL}/rest/v1/fin_records?coleccion=eq.sugerencias&deleted=eq.false&order=server_ts.desc&limit=100`, {
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
            'x-sync-key': SUGERENCIAS_SYNC_KEY
          }
        });
        if (sugRes.ok) {
          const sRows = await sugRes.json();
          if (Array.isArray(sRows)) {
            for (const sr of sRows) {
              const sd = sanitizeObject(sr.data || {});
              if (sd && sd.categoria === 'ejercicio_propuesto' && sd.ejPropuesto && sd.ejPropuesto.id) {
                if (!mergedMap.has(sd.ejPropuesto.id)) {
                  mergedMap.set(sd.ejPropuesto.id, { ...sd.ejPropuesto, syncedCloud: true });
                }
              }
            }
          }
        }
      }
    } catch (_) {}

    const list = Array.from(mergedMap.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    saveCachedPropuestos(list);
    return list;
  };

  /**
   * Actualiza el estado de curación de un ejercicio propuesto (solo Administrador).
   */
  Store.actualizarEstadoEjercicioPropuestoAdmin = async function (propId, nuevoEstado) {
    if (!Store.user || !Store.user.isAdmin || !propId) return { ok: false };
    const cached = getCachedPropuestos();
    let target = cached.find(x => x.id === propId);
    if (!target) {
      target = { id: propId, estado: nuevoEstado, updatedAt: Date.now() };
      cached.unshift(target);
    } else {
      target.estado = nuevoEstado;
      target.updatedAt = Date.now();
    }
    saveCachedPropuestos(cached);

    try {
      if (typeof fetch === 'function') {
        await fetch(`${SUPABASE_URL}/rest/v1/fin_records`, {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
            'Content-Type': 'application/json',
            'x-sync-key': SUGERENCIAS_SYNC_KEY,
            'Prefer': 'resolution=merge-duplicates,return=minimal'
          },
          body: JSON.stringify({
            sync_key: SUGERENCIAS_SYNC_KEY,
            coleccion: 'ejercicios_propuestos',
            id: String(propId),
            data: target,
            updated_at: Date.now(),
            deleted: nuevoEstado === 'descartado'
          })
        });
      }
    } catch (_) {}
    return { ok: true, item: target };
  };

  return Store;
});
