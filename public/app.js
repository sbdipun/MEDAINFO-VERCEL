(() => {
  class MediaInfoAPIClient {
    constructor() {
      this.apiUrl = '/api/mediainfo';
      this.currentData = null;
      this.lastPlainText = '';
      this.activeTrackFilter = 'all';
      this.checkAPI();
    }

    async checkAPI() {
      const statusDot = document.getElementById('statusDot');
      const apiStatus = document.getElementById('apiStatus');
      if (!statusDot || !apiStatus) return;

      try {
        const response = await fetch(this.apiUrl, { method: 'GET' });
        if (response.ok) {
          statusDot.className = 'api-status status-online';
          apiStatus.innerHTML = '<span class="api-status status-online"></span> API Online';
        } else {
          statusDot.className = 'api-status status-offline';
          apiStatus.innerHTML = '<span class="api-status status-offline"></span> API Offline';
        }
      } catch (_error) {
        statusDot.className = 'api-status status-offline';
        apiStatus.innerHTML = '<span class="api-status status-offline"></span> API Offline';
      }
    }

    async analyzeFromUrl(url) {
      if (!this.isValidUrl(url)) {
        throw new Error('Please enter a valid URL.');
      }

      this.showProgress(true, 'Analyzing URL...');
      this.activeTrackFilter = 'all';
      this.hideError();
      this.showSkeleton(true);
      this.showInfoPanel(true);
      this.updateStatus('Contacting API...', 'info');

      try {
        const response = await fetch(this.apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url })
        });
        const result = await this.parseResponse(response);

        this.currentData = result.data;
        this.fillFileInfo(result.fileInfo || {});
        this.displayResults(this.currentData);
        this.updateStatus('Analysis complete!', 'success');

        return result;
      } catch (error) {
        this.showError(`Analysis failed: ${error.message}`);
        this.updateStatus('Failed', 'error');
        throw error;
      } finally {
        this.showProgress(false);
      }
    }

    async analyzeFromFile(file) {
      if (!file) {
        throw new Error('Please select a file.');
      }

      if (file.size > 50 * 1024 * 1024) {
        throw new Error('File size exceeds 50MB limit.');
      }

      this.showProgress(true, 'Uploading and analyzing file...');
      this.activeTrackFilter = 'all';
      this.hideError();
      this.showSkeleton(true);
      this.showInfoPanel(true);
      this.updateStatus('Uploading file...', 'info');

      const fileNameEl = document.getElementById('fileName');
      const fileSizeEl = document.getElementById('fileSize');
      const methodEl = document.getElementById('analysisMethod');
      if (fileNameEl) fileNameEl.textContent = file.name;
      if (fileSizeEl) fileSizeEl.textContent = this.formatBytes(file.size);
      if (methodEl) methodEl.textContent = 'upload';

      try {
        const formData = new FormData();
        formData.append('file', file);

        const response = await fetch(this.apiUrl, {
          method: 'POST',
          body: formData
        });
        const result = await this.parseResponse(response);

        this.currentData = result.data;
        this.fillFileInfo(result.fileInfo || {}, file.size);
        this.displayResults(this.currentData);
        this.updateStatus('Analysis complete!', 'success');

        return result;
      } catch (error) {
        this.showError(`Upload failed: ${error.message}`);
        this.updateStatus('Failed', 'error');
        throw error;
      } finally {
        this.showProgress(false);
      }
    }

    async parseResponse(response) {
      const raw = await response.text();
      let parsed;

      try {
        parsed = raw ? JSON.parse(raw) : {};
      } catch (_error) {
        if (response.status === 504 || (raw || '').includes('FUNCTION_INVOCATION_TIMEOUT')) {
          throw new Error('Server timed out while analyzing media.');
        }
        const preview = (raw || '').replace(/\s+/g, ' ').slice(0, 180);
        throw new Error(`Server returned non-JSON response (HTTP ${response.status}): ${preview || 'empty body'}`);
      }

      if (!response.ok) {
        const primary = parsed.error || `HTTP ${response.status}`;
        const details = parsed.message;
        if (details && details !== primary) {
          throw new Error(`${primary}: ${details}`);
        }
        throw new Error(primary);
      }

      return parsed;
    }

    fillFileInfo(fileInfo, fallbackSize = 0) {
      const fileNameEl = document.getElementById('fileName');
      const fileSizeEl = document.getElementById('fileSize');
      const methodEl = document.getElementById('analysisMethod');
      const bitrateEl = document.getElementById('overallBitrate');

      if (fileNameEl) fileNameEl.textContent = fileInfo.filename || 'Unknown';
      if (fileSizeEl) {
        fileSizeEl.textContent = fileInfo.sizeFormatted || this.formatBytes(fileInfo.size || fallbackSize);
      }
      if (methodEl) methodEl.textContent = fileInfo.type || '-';

      const tracks = this.currentData?.media?.track || [];
      const generalTrack = tracks.find((t) => t['@type'] === 'General');
      const duration = generalTrack ? parseFloat(generalTrack.Duration) : 0;
      const size = fileInfo.size || fallbackSize;

      if (bitrateEl) {
        if (duration > 0 && size > 0 && window.MediaInfoFormatter) {
          bitrateEl.textContent = MediaInfoFormatter.formatBitrate((size * 8) / duration);
        } else {
          bitrateEl.textContent = '-';
        }
      }
    }

    displayResults(data) {
      this.showSkeleton(false);

      const contentEl = document.getElementById('mediaInfoContent');
      const treeEl = document.getElementById('mediaInfoTree');
      const trackBarsEl = document.getElementById('trackBars');
      const toggleAllBtn = document.getElementById('toggleAllBtn');
      const activeFormatBtn = document.querySelector('.format-btn.active');
      const resultsSection = document.querySelector('.results-section');
      if (!contentEl || !activeFormatBtn || !resultsSection) return;

      const format = activeFormatBtn.dataset.format;
      const tracks = data?.media?.track || [];
      const fallbackData = tracks.length ? tracks : data;

      if (format === 'summary') {
        const text = this.formatAsSummary(data);
        this.lastPlainText = text || '';
        contentEl.textContent = text || 'No media info returned.';
        contentEl.style.display = 'block';
        if (treeEl) treeEl.style.display = 'none';
        if (trackBarsEl) trackBarsEl.style.display = 'none';
        if (toggleAllBtn) toggleAllBtn.style.display = 'none';
      } else {
        const plainText = this.formatAsTree(fallbackData);
        this.lastPlainText = plainText || '';

        if (tracks.length && treeEl) {
          this.renderTrackBars(tracks);
          this.renderTreeView(tracks);
          contentEl.style.display = 'none';
          treeEl.style.display = 'flex';
          if (trackBarsEl) trackBarsEl.style.display = 'grid';
          if (toggleAllBtn) {
            toggleAllBtn.style.display = 'inline-flex';
            toggleAllBtn.textContent = 'Collapse All';
          }
        } else {
          contentEl.textContent = plainText || 'No media info returned.';
          contentEl.style.display = 'block';
          if (treeEl) treeEl.style.display = 'none';
          if (trackBarsEl) trackBarsEl.style.display = 'none';
          if (toggleAllBtn) toggleAllBtn.style.display = 'none';
        }
      }

      resultsSection.style.display = 'block';
    }

    getTrackCategory(type) {
      if (type === 'General') return 'general';
      if (type === 'Video') return 'video';
      if (type === 'Audio') return 'audio';
      if (type === 'Text') return 'subs';
      return 'other';
    }

    getTrackSummary(category, trackList) {
      if (!trackList.length) return 'None detected';
      const first = trackList[0];

      if (category === 'general') {
        const parts = [];
        if (first.Format) parts.push(first.Format);
        if (first.Duration) parts.push(this.formatDuration(first.Duration));
        if (first.FileSize) parts.push(this.formatBytes(parseInt(first.FileSize, 10)));
        return parts.join(' • ') || 'Container info';
      }

      if (category === 'video') {
        const parts = [];
        if (first.Format) parts.push(first.Format);
        if (first.Width && first.Height) parts.push(`${first.Width}×${first.Height}`);
        if (first.FrameRate) parts.push(`${first.FrameRate} fps`);
        return parts.join(' • ') || 'Video stream';
      }

      if (category === 'audio') {
        const codecs = [...new Set(trackList.map((t) => t.Format).filter(Boolean))];
        const langs = [...new Set(trackList.map((t) => this.formatLanguage(t.Language)).filter((l) => l && l !== 'Unknown'))];
        const parts = [];
        if (codecs.length) parts.push(codecs.slice(0, 2).join('/'));
        if (langs.length) parts.push(langs.slice(0, 2).join(', '));
        else if (first.Channels) parts.push(`${first.Channels} ch`);
        if (first.BitRate) parts.push(this.formatBitrate(first.BitRate));
        return parts.join(' • ') || 'Audio stream';
      }

      if (category === 'subs') {
        const formats = [...new Set(trackList.map((t) => t.Format).filter(Boolean))];
        const langs = [...new Set(trackList.map((t) => this.formatLanguage(t.Language)).filter((l) => l && l !== 'Unknown'))];
        const parts = [];
        if (formats.length) parts.push(formats.slice(0, 2).join('/'));
        if (langs.length) parts.push(langs.slice(0, 3).join(', '));
        return parts.join(' • ') || 'Subtitle stream';
      }

      return `${trackList.length} track(s)`;
    }

    renderTrackBars(tracks) {
      const container = document.getElementById('trackBars');
      if (!container) return;

      const grouped = {
        general: [],
        video: [],
        audio: [],
        subs: []
      };

      tracks.forEach((track) => {
        const cat = this.getTrackCategory(track['@type']);
        if (grouped[cat]) grouped[cat].push(track);
      });

      const barDefs = [
        { key: 'general', label: 'General', icon: 'G' },
        { key: 'video', label: 'Video', icon: 'V' },
        { key: 'audio', label: 'Audio', icon: 'A' },
        { key: 'subs', label: 'Subs', icon: 'S' }
      ];

      container.innerHTML = '';
      barDefs.forEach(({ key, label, icon }) => {
        const list = grouped[key];
        const bar = document.createElement('button');
        bar.type = 'button';
        bar.className = `track-bar track-bar-${key}`;
        if (list.length === 0) bar.classList.add('is-empty');
        if (this.activeTrackFilter === key) bar.classList.add('is-active');

        const top = document.createElement('div');
        top.className = 'track-bar-top';

        const titleWrap = document.createElement('span');
        titleWrap.className = 'track-bar-title';

        const iconEl = document.createElement('span');
        iconEl.className = 'track-bar-icon';
        iconEl.textContent = icon;

        const nameEl = document.createElement('span');
        nameEl.textContent = label;

        titleWrap.appendChild(iconEl);
        titleWrap.appendChild(nameEl);

        const countEl = document.createElement('span');
        countEl.className = 'track-bar-count';
        countEl.textContent = String(list.length);

        top.appendChild(titleWrap);
        top.appendChild(countEl);

        const meta = document.createElement('div');
        meta.className = 'track-bar-meta';
        meta.textContent = this.getTrackSummary(key, list);

        bar.appendChild(top);
        bar.appendChild(meta);

        bar.addEventListener('click', () => {
          if (list.length === 0) return;
          this.activeTrackFilter = this.activeTrackFilter === key ? 'all' : key;
          this.renderTrackBars(tracks);
          this.renderTreeView(tracks);
        });

        container.appendChild(bar);
      });
    }

    getTrackTitle(track, index) {
      const type = track['@type'] || 'Track';
      const order = track['@typeorder'] || index;
      if (type === 'General') return 'General';
      if (type === 'Video') return `Video #${track['@typeorder'] || 1}`;
      if (type === 'Audio') return `Audio #${order}`;
      if (type === 'Text') return `Subtitle #${order}`;
      return `${type} #${order}`;
    }

    getTrackPills(track) {
      const type = track['@type'];
      const pills = [];
      if (type === 'General') {
        if (track.Format) pills.push(track.Format);
        if (track.Duration) pills.push(this.formatDuration(track.Duration));
        if (track.OverallBitRate) pills.push(this.formatBitrate(track.OverallBitRate));
      } else if (type === 'Video') {
        if (track.Format) pills.push(track.Format);
        if (track.Width && track.Height) pills.push(`${track.Width}×${track.Height}`);
        if (track.FrameRate) pills.push(`${track.FrameRate} fps`);
        if (track.BitRate) pills.push(this.formatBitrate(track.BitRate));
      } else if (type === 'Audio') {
        if (track.Format) pills.push(track.Format);
        if (track.Channels) pills.push(`${track.Channels} ch`);
        if (track.Language) pills.push(this.formatLanguage(track.Language));
        if (track.BitRate) pills.push(this.formatBitrate(track.BitRate));
      } else if (type === 'Text') {
        if (track.Format) pills.push(track.Format);
        if (track.Language) pills.push(this.formatLanguage(track.Language));
        if (track.Title) pills.push(track.Title);
      }
      return pills.filter(Boolean).slice(0, 4);
    }

    buildTreeNode(entries) {
      const list = document.createElement('div');
      list.className = 'tree-branch';

      entries.forEach(([key, value]) => {
        if (value && typeof value === 'object') {
          const group = document.createElement('div');
          group.className = 'tree-group';

          const header = document.createElement('button');
          header.type = 'button';
          header.className = 'tree-group-toggle';

          const chevron = document.createElement('span');
          chevron.className = 'tree-chevron';
          chevron.textContent = '▾';

          const keyEl = document.createElement('span');
          keyEl.className = 'tree-key';
          keyEl.textContent = key;

          const countEl = document.createElement('span');
          countEl.className = 'tree-subcount';
          const childEntries = Array.isArray(value)
            ? value.map((v, idx) => [`[${idx}]`, v])
            : Object.entries(value);
          countEl.textContent = `${childEntries.length} items`;

          header.appendChild(chevron);
          header.appendChild(keyEl);
          header.appendChild(countEl);

          const body = this.buildTreeNode(childEntries);
          header.addEventListener('click', () => {
            group.classList.toggle('is-collapsed');
          });

          group.appendChild(header);
          group.appendChild(body);
          list.appendChild(group);
        } else {
          const row = document.createElement('div');
          row.className = 'tree-row';

          const keyEl = document.createElement('span');
          keyEl.className = 'tree-key';
          keyEl.textContent = key;

          const formatted = this.formatValue(key, value);
          const valEl = document.createElement('span');
          const rawNum = typeof value === 'number' || (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim()));
          valEl.className = rawNum ? 'tree-value tree-number' : 'tree-value';
          valEl.textContent = formatted !== undefined && formatted !== null ? String(formatted) : '';

          row.appendChild(keyEl);
          row.appendChild(valEl);
          list.appendChild(row);
        }
      });

      return list;
    }

    renderTreeView(tracks) {
      const treeEl = document.getElementById('mediaInfoTree');
      if (!treeEl) return;

      treeEl.innerHTML = '';
      const filtered = this.activeTrackFilter === 'all'
        ? tracks
        : tracks.filter((t) => this.getTrackCategory(t['@type']) === this.activeTrackFilter);

      if (!filtered.length) {
        const empty = document.createElement('div');
        empty.className = 'tree-empty';
        empty.textContent = 'No tracks match the selected filter.';
        treeEl.appendChild(empty);
        return;
      }

      filtered.forEach((track, idx) => {
        const category = this.getTrackCategory(track['@type']);
        const card = document.createElement('div');
        card.className = `tree-track tree-track-${category}`;

        const header = document.createElement('button');
        header.type = 'button';
        header.className = 'tree-track-header';

        const left = document.createElement('div');
        left.className = 'tree-track-left';

        const chevron = document.createElement('span');
        chevron.className = 'tree-chevron';
        chevron.textContent = '▾';

        const badge = document.createElement('span');
        badge.className = `tree-track-badge badge-${category}`;
        badge.textContent = category === 'subs' ? 'SUBS' : (track['@type'] || 'TRACK').toUpperCase();

        const title = document.createElement('span');
        title.className = 'tree-track-title';
        title.textContent = this.getTrackTitle(track, idx + 1);

        left.appendChild(chevron);
        left.appendChild(badge);
        left.appendChild(title);

        const pillsWrap = document.createElement('div');
        pillsWrap.className = 'tree-track-pills';
        this.getTrackPills(track).forEach((pillText) => {
          const pill = document.createElement('span');
          pill.className = 'tree-pill';
          pill.textContent = pillText;
          pillsWrap.appendChild(pill);
        });

        header.appendChild(left);
        header.appendChild(pillsWrap);

        const entries = Object.entries(track).filter(([k]) => k !== '@type' && k !== '@typeorder');
        const body = document.createElement('div');
        body.className = 'tree-track-body';
        body.appendChild(this.buildTreeNode(entries));

        header.addEventListener('click', () => {
          card.classList.toggle('is-collapsed');
        });

        card.appendChild(header);
        card.appendChild(body);
        treeEl.appendChild(card);
      });
    }

    formatAsTree(data, level = 0, parentKey = '') {
      if (!data) return '';

      const indent = '  '.repeat(level);
      let out = '';

      if (Array.isArray(data)) {
        const isTrackArray = (parentKey === 'track' || parentKey === '') && data[0] && data[0]['@type'];

        data.forEach((item, i) => {
          if (isTrackArray && item['@type']) {
            const type = item['@type'];
            const order = item['@typeorder'] || i;
            let title = type;
            if (type === 'Audio') title = `Audio #${order}`;
            if (type === 'Text') title = `Subtitle #${order}`;

            out += `${indent}----- ${title} -----\n`;

            Object.entries(item).forEach(([key, value]) => {
              if (key === '@type' || key === '@typeorder') return;

              if (value && typeof value === 'object') {
                out += `${indent}  ${key}:\n`;
                out += this.formatAsTree(value, level + 2, key);
              } else {
                out += `${indent}  ${key}: ${this.formatValue(key, value)}\n`;
              }
            });
            out += '\n';
          } else {
            out += `${indent}[${i}]:\n`;
            out += this.formatAsTree(item, level + 1, parentKey);
          }
        });

        return out;
      }

      if (typeof data === 'object') {
        Object.entries(data).forEach(([key, value]) => {
          if (value && typeof value === 'object') {
            out += `${indent}${key}:\n`;
            out += this.formatAsTree(value, level + 1, key);
          } else {
            out += `${indent}${key}: ${this.formatValue(key, value)}\n`;
          }
        });
        return out;
      }

      return `${indent}${data}\n`;
    }

    formatAsSummary(data) {
      const tracks = data?.media?.track || [];
      if (!tracks.length) return 'No track summary available.';

      let out = '';
      tracks.forEach((track) => {
        const type = track['@type'] || 'Unknown';
        out += `--- ${type} Track ---\n`;

        if (type === 'General') {
          out += `Format: ${track.Format || 'Unknown'}\n`;
          out += `Duration: ${track.Duration ? this.formatDuration(track.Duration) : 'Unknown'}\n`;
          out += `Size: ${this.formatBytes(parseInt(track.FileSize || '0', 10))}\n`;
          out += `Bit Rate: ${this.formatBitrate(track.OverallBitRate)}\n`;
        } else if (type === 'Video') {
          out += `Codec: ${track.Format || 'Unknown'}\n`;
          out += `Resolution: ${track.Width || '?'}x${track.Height || '?'}\n`;
          out += `Frame Rate: ${track.FrameRate || 'Unknown'} fps\n`;
          out += `Bit Rate: ${this.formatBitrate(track.BitRate)}\n`;
        } else if (type === 'Audio') {
          out += `Codec: ${track.Format || 'Unknown'}\n`;
          out += `Channels: ${track.Channels || 'Unknown'}\n`;
          out += `Language: ${this.formatLanguage(track.Language)}\n`;
          out += `Sample Rate: ${track.SamplingRate || 'Unknown'} Hz\n`;
          out += `Bit Rate: ${this.formatBitrate(track.BitRate)}\n`;
        } else if (type === 'Text') {
          out += `Format: ${track.Format || 'Unknown'}\n`;
          out += `Language: ${this.formatLanguage(track.Language)}\n`;
        }

        out += '\n';
      });

      return out;
    }

    formatValue(key, value) {
      if (window.MediaInfoFormatter && typeof MediaInfoFormatter.formatValue === 'function') {
        return MediaInfoFormatter.formatValue(key, value);
      }
      return value;
    }

    formatDuration(seconds) {
      const n = parseFloat(seconds);
      if (Number.isNaN(n)) return 'Unknown';
      if (window.MediaInfoFormatter) return MediaInfoFormatter.formatDuration(n);

      const hrs = Math.floor(n / 3600);
      const mins = Math.floor((n % 3600) / 60);
      const secs = Math.floor(n % 60);
      return hrs > 0 ? `${hrs}h ${mins}m ${secs}s` : `${mins}m ${secs}s`;
    }

    formatBitrate(bps) {
      const n = parseFloat(bps);
      if (Number.isNaN(n) || n <= 0) return 'Unknown';
      if (window.MediaInfoFormatter) return MediaInfoFormatter.formatBitrate(n);
      return `${Math.round(n / 1000)} Kbps`;
    }

    formatLanguage(code) {
      if (window.MediaInfoFormatter) return MediaInfoFormatter.formatLanguage(code) || 'Unknown';
      return code || 'Unknown';
    }

    showProgress(show, text = 'Processing...') {
      const container = document.getElementById('progressContainer');
      const statusText = document.getElementById('statusText');
      const fill = document.getElementById('progressFill');
      if (!container || !statusText || !fill) return;

      container.style.display = show ? 'block' : 'none';
      statusText.textContent = text;
      fill.style.width = show ? '70%' : '0%';
    }

    showSkeleton(show) {
      const skeleton = document.getElementById('skeletonLoader');
      const content = document.getElementById('mediaInfoContent');
      const treeEl = document.getElementById('mediaInfoTree');
      if (!skeleton || !content) return;

      skeleton.style.display = show ? 'block' : 'none';
      if (show) {
        content.style.display = 'none';
        if (treeEl) treeEl.style.display = 'none';
      }
    }

    showInfoPanel(show) {
      const panel = document.getElementById('infoPanel');
      if (panel) panel.style.display = show ? 'grid' : 'none';
    }

    showError(message) {
      const errorEl = document.getElementById('errorBox');
      if (!errorEl) return;
      errorEl.textContent = message;
      errorEl.style.display = 'block';
    }

    hideError() {
      const errorEl = document.getElementById('errorBox');
      if (!errorEl) return;
      errorEl.textContent = '';
      errorEl.style.display = 'none';
    }

    updateStatus(message) {
      const footerStatus = document.getElementById('footerStatus');
      const analysisStatus = document.getElementById('analysisStatus');
      if (footerStatus) footerStatus.textContent = message;
      if (analysisStatus) analysisStatus.textContent = message;
    }

    formatBytes(bytes) {
      const n = Number(bytes);
      if (!Number.isFinite(n) || n <= 0) return '0 Bytes';
      const units = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
      const i = Math.floor(Math.log(n) / Math.log(1024));
      return `${(n / Math.pow(1024, i)).toFixed(2)} ${units[i]}`;
    }

    isValidUrl(value) {
      try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:';
      } catch (_error) {
        return false;
      }
    }
  }

  function setButtonLoading(button, loading, label) {
    if (!button) return;
    const textEl = button.querySelector('.btn-text');
    button.disabled = loading;
    if (textEl && label) {
      textEl.textContent = loading ? 'Working...' : label;
    }
  }

  function setupTabs() {
    const tabs = Array.from(document.querySelectorAll('.tab'));
    const map = {
      url: document.getElementById('urlTab'),
      upload: document.getElementById('uploadTab')
    };

    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.tab;
        tabs.forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');

        Object.entries(map).forEach(([key, el]) => {
          if (!el) return;
          el.style.display = key === target ? 'block' : 'none';
        });
      });
    });
  }

  function setupThemeToggle() {
    const toggle = document.getElementById('themeToggle');
    if (!toggle) return;

    const saved = localStorage.getItem('theme');
    if (saved === 'dark') {
      document.body.classList.add('dark');
    }

    toggle.addEventListener('click', () => {
      document.body.classList.toggle('dark');
      const current = document.body.classList.contains('dark') ? 'dark' : 'light';
      localStorage.setItem('theme', current);
    });
  }

  function setupCopyButton(client) {
    const copyBtn = document.getElementById('copyBtn');
    const contentEl = document.getElementById('mediaInfoContent');
    if (!copyBtn || !contentEl) return;

    copyBtn.addEventListener('click', async () => {
      const text = client.lastPlainText || contentEl.textContent || '';
      try {
        await navigator.clipboard.writeText(text);
        const previous = copyBtn.textContent;
        copyBtn.textContent = 'Copied';
        setTimeout(() => {
          copyBtn.textContent = previous;
        }, 1200);
      } catch (_error) {
        alert('Clipboard copy failed.');
      }
    });
  }

  function setupToggleAllButton() {
    const toggleAllBtn = document.getElementById('toggleAllBtn');
    const treeEl = document.getElementById('mediaInfoTree');
    if (!toggleAllBtn || !treeEl) return;

    toggleAllBtn.addEventListener('click', () => {
      const tracks = Array.from(treeEl.querySelectorAll('.tree-track'));
      if (!tracks.length) return;
      const anyExpanded = tracks.some((t) => !t.classList.contains('is-collapsed'));
      tracks.forEach((t) => t.classList.toggle('is-collapsed', anyExpanded));
      toggleAllBtn.textContent = anyExpanded ? 'Expand All' : 'Collapse All';
    });
  }

  function setupFormatButtons(client) {
    const buttons = Array.from(document.querySelectorAll('.format-btn'));
    buttons.forEach((btn) => {
      btn.addEventListener('click', () => {
        buttons.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        if (client.currentData) {
          client.displayResults(client.currentData);
        }
      });
    });
  }

  function init() {
    const client = new MediaInfoAPIClient();

    const urlInput = document.getElementById('urlInput');
    const analyzeUrlBtn = document.getElementById('analyzeUrlBtn');
    const fileInput = document.getElementById('fileInput');
    const analyzeFileBtn = document.getElementById('analyzeFileBtn');

    setupTabs();
    setupThemeToggle();
    setupCopyButton(client);
    setupToggleAllButton();
    setupFormatButtons(client);

    if (analyzeUrlBtn && urlInput) {
      analyzeUrlBtn.addEventListener('click', async () => {
        const url = urlInput.value.trim();
        setButtonLoading(analyzeUrlBtn, true, 'Analyze URL');
        try {
          await client.analyzeFromUrl(url);
        } catch (_error) {
          // handled by client
        } finally {
          setButtonLoading(analyzeUrlBtn, false, 'Analyze URL');
        }
      });

      urlInput.addEventListener('keydown', async (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        analyzeUrlBtn.click();
      });
    }

    if (analyzeFileBtn && fileInput) {
      analyzeFileBtn.addEventListener('click', async () => {
        const file = fileInput.files && fileInput.files[0];
        setButtonLoading(analyzeFileBtn, true, 'Upload & Analyze');
        try {
          await client.analyzeFromFile(file);
        } catch (_error) {
          // handled by client
        } finally {
          setButtonLoading(analyzeFileBtn, false, 'Upload & Analyze');
        }
      });
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
