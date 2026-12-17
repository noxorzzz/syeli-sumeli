/* «Съели сумели» — настройки сайта.
 *
 * orderEndpoint — адрес воркера, который отправляет заказы в Telegram
 * (инструкция: server/README.md).
 *
 * Пустая строка = демо-режим: заказы и брони никуда не отправляются.
 * Пример после деплоя:
 *   orderEndpoint: 'https://syeli-orders.example.workers.dev'
 */
window.SYELI_CONFIG = {
  orderEndpoint: '',
};
