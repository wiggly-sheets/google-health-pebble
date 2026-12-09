#pragma once

/* Host stub for the Pebble SDK header: only what storage.c touches. */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <time.h>

bool persist_exists(uint32_t key);
int persist_get_size(uint32_t key);
int persist_read_data(uint32_t key, void *buffer, size_t buffer_size);
int persist_write_data(uint32_t key, const void *data, size_t data_size);
