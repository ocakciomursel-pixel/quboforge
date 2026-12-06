// SPDX-License-Identifier: Apache-2.0
import { createFactoryProfileStore, parseFactoryProfile, serializeFactoryProfile, FACTORY_PROFILE_MAX_BYTES } from '../src/factory_profile.mjs';

export function initFactoryProfile({ marble, snapshotFleet, restoreFleet, download }) {
  const $ = id => document.getElementById(id);
  if (!$('factoryProfileSave')) return;
  const store = createFactoryProfileStore();
  const report = message => { $('factoryProfileStatus').textContent = message; };
  const snapshot = () => ({ version: 1, marble: marble.snapshot(), fleet: snapshotFleet() });
  const save = () => {
    try {
      const { persisted } = store.save(snapshot());
      report(persisted ? 'Fabrika profili bu tarayıcıya kaydedildi.' : 'Tarayıcı depolaması kullanılamıyor. Profil bu oturumda tutuluyor; kalıcı kopya için JSON Dışa Aktar kullanın.');
      return true;
    } catch (e) { report(`Profil kaydedilemedi: ${e.message}`); return false; }
  };
  const restore = profile => {
    // parse/validate has already completed for both modules before any edits.
    marble.restore(profile.marble); restoreFleet(profile.fleet);
  };
  $('factoryProfileSave').addEventListener('click', save);
  $('factoryProfileLoad').addEventListener('click', () => {
    try {
      const profile = store.load();
      if (!profile) { report('Kayıtlı profil yok. Önce kaydedin veya bir JSON dosyası içe aktarın.'); return; }
      restore(profile); report('Fabrika profili yüklendi; kesim ve filo planları yeniden hesaplandı.');
    } catch (e) { report(`Profil yüklenemedi: ${e.message}`); }
  });
  $('factoryProfileExport').addEventListener('click', () => {
    try {
      // Export current inputs directly, including when localStorage is blocked.
      download('o2io-fabrika-profili-v1.json', serializeFactoryProfile(snapshot()), 'application/json;charset=utf-8');
      report('Fabrika profili JSON olarak dışa aktarıldı.');
    } catch (e) { report(`Profil dışa aktarılamadı: ${e.message}`); }
  });
  $('factoryProfileImport').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      if (file.size > FACTORY_PROFILE_MAX_BYTES) throw new Error('Profil dosyası en fazla 1 MB olabilir.');
      const profile = parseFactoryProfile(await file.text());
      restore(profile);
      const { persisted } = store.save(profile);
      report(persisted ? 'JSON profili içe aktarıldı ve bu tarayıcıya kaydedildi.' : 'JSON profili içe aktarıldı. Depolama kapalı; profil bu oturumda tutuluyor.');
    } catch (e) { report(`JSON profili içe aktarılamadı: ${e.message}`); }
    finally { e.target.value = ''; }
  });
}
