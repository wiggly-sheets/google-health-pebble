#include "storage.h"

_Static_assert(sizeof(Summary) <= 192, "the summary record must stay small");

bool storage_load(Summary *out) {
  if (!persist_exists(STORE_KEY)) return false;
  if (persist_get_size(STORE_KEY) != (int)sizeof(Summary)) return false;
  Summary record;
  if (persist_read_data(STORE_KEY, &record, sizeof(record)) != (int)sizeof(record)) return false;
  if (record.version != STORE_VERSION) return false;
  *out = record;
  return true;
}

void storage_save(const Summary *summary) {
  Summary record = *summary;
  record.version = STORE_VERSION;
  persist_write_data(STORE_KEY, &record, sizeof(record));
}

void storage_clear(void) {
  persist_delete(STORE_KEY);
}
