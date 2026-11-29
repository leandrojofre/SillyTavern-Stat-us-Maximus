import {
    extension_prompt_roles,
    getFreeDataUid,
    messageBelongsToChar,
    generateUUID,
    metadataName,
    getThumbnailUrl,
    context,
    unEscapeNewlines,
    saveMetadataSafe,
    extensionSettings,
    parseValue,
    unEscapeAll,
    getParticipant,
} from '../../index.js';

import { StatusEntry, entryTemplate } from './StatusEntry.js';

export {
    Status
};

/** @typedef {StatUsMaximus.StatusData} StatusData */
/** @typedef {StatUsMaximus.EntryData} EntryData */
/** @typedef {StatUsMaximus.UserCharacter} UserCharacter */

/** @type {StatusData} */
const statusTemplate = Object.freeze({
    data_version: 0,
    avatar: '',
    thumbnail: '',
    name: '',
    role: extension_prompt_roles.SYSTEM,
    separator: '\n',
    def_entry_separator: '',
    prefix: '',
    suffix: '',
    depth: -1,
    force_depth: -1,
    last_mes_id: -1,
    enabled: true,
    scan_entries: true,
    is_user: false,
    is_detached: false,
    is_collapsed: false,
    entries: {}
});

const replaceMacrosOptions = {
    newlines: true,
    macros: true,
    comments: true,
    macroParser: 'getValues'
};

/**
 * @param {string} [starterAvatar]
 * @returns {string}
 */
function createAvatarUIDForDetached(starterAvatar = '') {
    starterAvatar = String(starterAvatar || '');

    /** @type {any[]} */
    const statuses = context().chatMetadata[metadataName];
    let newAvatar = starterAvatar || generateUUID();
    let isAvatarRepeated = statuses.some(status => status.avatar === newAvatar);

    if (!isAvatarRepeated) return newAvatar;

    for (let i = 0; isAvatarRepeated && i < 50; i++) {
        newAvatar = generateUUID();
        isAvatarRepeated = statuses.some(status => status.avatar === newAvatar);
    }

    return newAvatar;
}

/**
 * @param {StatusData} statusData
 * @returns {StatusData}
 */
function migrateV0Data(statusData) {
    const dataVersion = statusData?.data_version ?? 0;

    if (dataVersion > 0) return statusData;

    statusData = structuredClone(statusData);

    // If it has entries as array, turn into object - Compatibility with older data versions - Remove in months
    if ('entries' in statusData && Array.isArray(statusData.entries)) {
        statusData.entries = statusData.entries.reduce((acc, entry) => {
            const safeEntry = Object.assign({}, structuredClone(entryTemplate), entry);
            const uid = String(safeEntry.uid ?? getFreeDataUid(acc));

            acc[uid] = safeEntry;

            return acc;
        }, {});
    }

    if ('forceDepth' in statusData)
        statusData.force_depth = statusData.forceDepth === '' ? -1 : Number(statusData.forceDepth ?? -1);

    statusData.data_version = 1;

    return statusData;
}

class Status {
    /** @type {StatusData} */ static template;
    /** @type {() => string} */ static createAvatarUID;

    /** @type {number} */ data_version;
    /** @type {string} */ avatar;
    /** @type {string} */ thumbnail;
    /** @type {string} */ name;
    /** @type {number} */ role;
    /** @type {string} */ separator;
    /** @type {string} */ def_entry_separator;
    /** @type {string} */ prefix;
    /** @type {string} */ suffix;
    /** @type {number} */ depth;
    /** @type {number} */ force_depth;
    /** @type {number} */ last_mes_id;
    /** @type {boolean} */ enabled;
    /** @type {boolean} */ scan_entries;
    /** @type {boolean} */ is_user;
    /** @type {boolean} */ is_detached;
    /** @type {boolean} */ is_collapsed;
    /** @type {Record<string, StatusEntry>} */ entries;

    /**
     * @param {StatusData?} [status={}] - The status data to initialize the Status object with. If not provided, default values will be used.
     */
    constructor(status = {avatar: ''}) {
        status = migrateV0Data(status);

        /** @type {StatusData} */
        const statusClean = {
            avatar: '',
            role: Number(extensionSettings.defaultPromptRole),
        };

        for (const key in Status.template) {
            const hasProperty = key in status;

            if (!hasProperty) continue;
            else statusClean[key] = status[key];
        }

        Object.assign(this, structuredClone(Status.template), structuredClone(statusClean));

        for (const [uid, entry] of Object.entries(this.entries ?? {})) {
            this.entries[uid] = new StatusEntry(entry);
        }

        if (!this.thumbnail) {
            this.thumbnail = this.getThumbnail();
        }

        if (!this.name) {
            this.name = this.getCharacter()?.name || '';
        }

        if (this.is_detached) {
            this.avatar = this.avatar || createAvatarUIDForDetached();
            this.is_user = false;
        }
    }

    /**
     * @param {string} key
     * @param {string|number|boolean} value
     * @returns {Status}
     */
    set(key, value) {
        const targetType = typeof statusTemplate[key];
        const invalidKey = key === 'entries' || !Object.keys(statusTemplate).includes(key);
        const invalidRole = !Object.values(extension_prompt_roles).includes(Number(value));

        if (invalidKey) return this;

        if (typeof value !== targetType) value = parseValue(value, targetType);
        if (typeof value === 'string') value = unEscapeNewlines(value);
        if (key === 'role' && invalidRole) value = extension_prompt_roles.SYSTEM;

        if (this[key] === value) return this;

        this[key] = value;

        saveMetadataSafe(extensionSettings.autoSaveMetadata);

        return this;
    }

    /**
     * @param {EntryData?} [data]
     * @returns {number}
     */
    addEntry(data = {}) {
        const rawEntry = new StatusEntry(data);
        const newUid = getFreeDataUid(this.entries);

        rawEntry.separator = data.separator ?? this.def_entry_separator;
        rawEntry.display_position = this.getMaxDisplayPosition();

        this.entries[newUid] = rawEntry;

        saveMetadataSafe(extensionSettings.autoSaveMetadata);

        return newUid;
    }

    /**
     * @param {number|string} uid
     * @returns {StatusEntry|undefined}
     */
    getEntry(uid) {
        return this.entries[uid];
    }

    /**
     * @param {number} uid
     * @returns {boolean}
     */
    delEntry(uid) {
        if (isNaN(Number(uid))) return false;

        const entry = this.entries[uid];

        if (!entry) return true;

        delete this.entries[uid];

        saveMetadataSafe(extensionSettings.autoSaveMetadata);

        return true;
    }

    /**
     * @returns {number}
     */
    getMaxDisplayPosition() {
        /** @type {StatusEntry[]} */
        const entries = Object.values(this.entries);

        if (!entries.length) return 0;

        let maxPosition = 0;

        for (const entry of entries) {
            if (entry.display_position > maxPosition) maxPosition = entry.display_position;
        }

        return maxPosition + 1;
    }

    /**
     * @returns {Character|UserCharacter}
     */
    getCharacter() {
        if (this.is_detached) return {
            avatar: this.avatar || StatUsMaximus.comment_avatar,
            name: this.name || 'Detached',
            description: '',
            is_user: false,
        };

        const { avatar, is_user, name } = this;
        const entity = getParticipant(avatar, {is_user}) || {
            avatar,
            name,
            description: '',
        };

        const charName = this.name || entity?.name;

        return {...entity, is_user, name: charName};
    }

    /**
     * @returns {string}
     */
    getThumbnail() {
        if (this.thumbnail) return this.thumbnail;

        this.set('thumbnail', this.is_detached ?
            StatUsMaximus.comment_avatar :
            getThumbnailUrl(this.is_user ? 'persona' : 'avatar', this.avatar)
        );

        return this.thumbnail;
    }

    /**
     * @param {Object} [options]
     * @param {boolean} [options.allowPrivate]
     * @param {boolean} [options.charIsGenerating]
     * @returns {string}
     */
    getPrompt({allowPrivate = true, charIsGenerating = false} = {}) {
        const entries = Object.keys(this.entries)
        .map(uid => this.getEntry(uid))
        .filter(entry => {
            const exists = entry !== undefined;

            if (!exists) return false;

            const isEnabled = entry.enabled;
            const isPrivate = allowPrivate && !charIsGenerating && entry.private;
            const isVisible = this.is_detached || !isPrivate;

            if (!isEnabled) return false;

            return isVisible;
        })
        .sort((a, b) => a.display_position - b.display_position)
        .map(function(entry) {
            const { value_uid } = entry;

            const key = entry.get('key') || '';
            const separator = entry.get('separator') || '';
            const value = entry.getValue(value_uid)?.value || '';

            return `${key}${separator}${value}`;
        })
        .filter(entry => entry?.length);

        if (!entries.length) return '';

        const prompt = this.prefix + entries.join(this.separator) + this.suffix;

        return unEscapeAll(prompt, {
            ...replaceMacrosOptions,
            character: this.getCharacter().name,
        });
    }

    /**
     * @returns {Status}
     */
    refreshPosition() {
        const { chat } = context();
        const chatLength = chat.length - 1;
        const chatEmpty = chatLength < 0;
        const lastChatID = Math.max(0, chatLength);

        if (this.is_detached) return this.set('last_mes_id', this.enabled ? lastChatID : -1);

        const { is_user } = this;
        const character = this.getCharacter();
        const lastID = chat.findLastIndex(m => messageBelongsToChar(m, character, is_user));

        if (lastID < 0)
            return this.set('last_mes_id', extensionSettings.alwaysIncludeUnmutedMembers ? lastChatID : -1);

        return this.set('last_mes_id', chatEmpty ? 0 : lastID);
    }

    /**
     * @typedef {Object} RefreshDepthOptions
     * @property {boolean?} [isGenerating]
     *
     * @param {RefreshDepthOptions?} [options]
     * @returns {Status}
     */
    refreshDepth({ isGenerating = false } = {}) {
        if (this.is_detached) return this.set('depth', this.enabled ? 0 : -1);
        if (isGenerating) return this.set('depth', 0);

        const { chat } = context();
        const { is_user } = this;

        const character = this.getCharacter();
        const chatShown = chat.filter(m => !m.is_system);
        const lastID = chatShown.findLastIndex(m => messageBelongsToChar(m, character, is_user));

        if (lastID < 0) return this.set('depth', -1);

        const chatLength = chatShown.length;
        const chatEmpty = chatLength < 1;

        return this.set('depth', chatEmpty ? 0 : (chatLength - lastID));
    }
}

Status.template = statusTemplate;
Status.createAvatarUID = createAvatarUIDForDetached;