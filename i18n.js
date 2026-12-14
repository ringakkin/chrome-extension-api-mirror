// API Mirror - i18n utility
// Simplifies Chrome i18n API usage

const i18n = {
    /**
     * Get translated message
     * @param {string} key - Message key
     * @param {Array} substitutions - Substitution parameters
     * @returns {string} Translated message
     */
    t(key, substitutions = []) {
        try {
            const message = chrome.i18n.getMessage(key, substitutions);
            return message || key; // Return key itself if translation not found
        } catch (error) {
            console.warn(`[i18n] Failed to get message for key: ${key}`, error);
            return key;
        }
    },

    /**
     * Initialize all i18n elements on the page
     * Supported attributes:
     * - data-i18n: Set element's textContent
     * - data-i18n-placeholder: Set input/textarea placeholder
     * - data-i18n-title: Set element's title attribute
     * - data-i18n-value: Set input's value attribute
     */
    initPage() {
        // Reflect the real UI language on <html lang="…">. The attribute cannot be
        // localized from HTML, and a stale value misleads screen readers, CJK font
        // fallback and Chrome's translate prompt.
        try {
            document.documentElement.lang = this.getLanguage();
        } catch (error) {
            // Non-fatal: keep the static attribute
        }

        // Translate textContent
        document.querySelectorAll('[data-i18n]').forEach(el => {
            const key = el.getAttribute('data-i18n');
            if (key) {
                el.textContent = this.t(key);
            }
        });

        // Translate placeholder
        document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
            const key = el.getAttribute('data-i18n-placeholder');
            if (key) {
                el.placeholder = this.t(key);
            }
        });

        // Translate title
        document.querySelectorAll('[data-i18n-title]').forEach(el => {
            const key = el.getAttribute('data-i18n-title');
            if (key) {
                el.title = this.t(key);
            }
        });

        // Translate value
        document.querySelectorAll('[data-i18n-value]').forEach(el => {
            const key = el.getAttribute('data-i18n-value');
            if (key) {
                el.value = this.t(key);
            }
        });
    },

    /**
     * Get current language
     * @returns {string} Language code, e.g. 'en', 'zh-CN'
     */
    getLanguage() {
        return chrome.i18n.getUILanguage();
    },

    /**
     * Check if current environment is Chinese
     * @returns {boolean}
     */
    isChinese() {
        const lang = this.getLanguage();
        return lang.startsWith('zh');
    }
};

// Auto-initialize after page load
if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => i18n.initPage());
    } else {
        // Document already loaded
        i18n.initPage();
    }
}

// Export for other scripts
if (typeof module !== 'undefined' && module.exports) {
    module.exports = i18n;
}
