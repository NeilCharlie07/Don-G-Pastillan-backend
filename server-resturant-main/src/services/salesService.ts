import { createClient, SupabaseClient } from '@supabase/supabase-js';

let supabase: SupabaseClient | null = null;

function getSupabaseClient(): SupabaseClient {
  if (supabase) return supabase;

  const url = process.env['SUPABASE_URL'];
  const key = process.env['SUPABASE_ANON_KEY'];

  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_ANON_KEY missing.');
  }

  supabase = createClient(url, key);
  return supabase;
}

/**
 * Convert date to PH timezone
 */
function toPH(date: Date) {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000);
}

/**
 * ISO week calculation (PH timezone supported)
 */
function getISOWeek(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

/**
 * Get start & end date of ISO Week
 */
function getISOWeekRange(week: number, year: number) {
  const simple = new Date(year, 0, 1 + (week - 1) * 7);
  const dow = simple.getDay();

  const start = new Date(simple);
  if (dow <= 4) start.setDate(simple.getDate() - dow + 1);
  else start.setDate(simple.getDate() + 8 - dow);

  const end = new Date(start);
  end.setDate(start.getDate() + 6);

  return {
    start: start.toISOString().split("T")[0],
    end: end.toISOString().split("T")[0],
  };
}

export class SalesService {
  /**
   * CREATE SALES RECORD
   */
  static async createSalesRecord(
    orderId: string,
    orderNumber: string,
    menuItemId: string,
    menuItemName: string,
    quantity: number,
    unitPrice: number,
    totalAmount: number,
    discountAmount: number,
    customerName: string | null,
    orderType: string,
    paymentMethod: string,
    paymentStatus: string,
    recordedBy: string
  ) {
    try {
      const db = getSupabaseClient();
      const now = new Date();
      const ph = toPH(now);

      const { data, error } = await db
        .from('sales_records')
        .insert({
          order_id: orderId,
          order_number: orderNumber,
          menu_item_id: menuItemId,
          menu_item_name: menuItemName,
          quantity,
          unit_price: unitPrice,
          total_amount: totalAmount,
          discount_amount: discountAmount,
          net_amount: totalAmount - discountAmount,
          customer_name: customerName,
          order_type: orderType,
          payment_method: paymentMethod,
          payment_status: paymentStatus,

          sale_date: ph.toISOString().split("T")[0],
          sale_time: ph.toTimeString().slice(0, 8),

          week_number: getISOWeek(ph),
          year_number: ph.getFullYear(),

          recorded_by: recordedBy,
        })
        .select();

      if (error) throw error;
      return { success: true, data };
    } catch (error) {
      console.error('Error creating sales record:', error);
      throw error;
    }
  }

  /**
   * BEST SELLERS THIS WEEK
   */
  static async getBestSellersThisWeek() {
    const ph = toPH(new Date());
    return await SalesService.getBestSellersByWeek(getISOWeek(ph), ph.getFullYear());
  }

  /**
   * BEST SELLERS BY WEEK (ISO RANGE)
   */
  static async getBestSellersByWeek(weekNumber: number, yearNumber: number) {
    try {
      const db = getSupabaseClient();
      const { start, end } = getISOWeekRange(weekNumber, yearNumber);

      const { data, error } = await db
        .from('sales_records')
        .select(`
          menu_item_id,
          menu_item_name,
          quantity,
          total_amount,
          sale_date
        `)
        .gte("sale_date", start)
        .lte("sale_date", end)
        .eq("payment_status", "paid");

      if (error) throw error;

      const map = new Map();

      data.forEach((r: any) => {
        if (!map.has(r.menu_item_id)) {
          map.set(r.menu_item_id, {
            menu_item_id: r.menu_item_id,
            menu_item_name: r.menu_item_name,
            total_quantity: 0,
            total_revenue: 0,
          });
        }
        const item = map.get(r.menu_item_id);
        item.total_quantity += Number(r.quantity);
        item.total_revenue += Number(r.total_amount);
      });

      const best = Array.from(map.values())
        .sort((a, b) => b.total_quantity - a.total_quantity)
        .map((item, i) => ({
          rank: i + 1,
          menu_item_id: item.menu_item_id,
          menu_item_name: item.menu_item_name,
          total_quantity: item.total_quantity,
          total_revenue: item.total_revenue.toFixed(2),
          average_daily_sales: (item.total_quantity / 7).toFixed(2),
        }));

      return { success: true, data: best, week: weekNumber, year: yearNumber };
    } catch (error) {
      console.error("Error fetching best sellers:", error);
      throw error;
    }
  }

  /**
   * GET SALES RECORDS
   */
  static async getSalesRecords(
    page: number = 1,
    limit: number = 50,
    filters?: {
      startDate?: string;
      endDate?: string;
      paymentStatus?: string;
      paymentMethod?: string;
      menuItemId?: string;
    }
  ) {
    try {
      const db = getSupabaseClient();
      let query = db.from('sales_records').select('*', { count: 'exact' });

      if (filters?.startDate) query = query.gte('sale_date', filters.startDate);
      if (filters?.endDate) query = query.lte('sale_date', filters.endDate);
      if (filters?.paymentStatus) query = query.eq('payment_status', filters.paymentStatus);
      if (filters?.paymentMethod) query = query.eq('payment_method', filters.paymentMethod);
      if (filters?.menuItemId) query = query.eq('menu_item_id', filters.menuItemId);

      const offset = (page - 1) * limit;

      const { data, error, count } = await query
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);

      if (error) throw error;

      const formatted = (data || []).map((r: any) => ({
        ...r,
        unit_price: Number(r.unit_price).toFixed(2),
        total_amount: Number(r.total_amount).toFixed(2),
        discount_amount: Number(r.discount_amount).toFixed(2),
        net_amount: Number(r.net_amount).toFixed(2),
      }));

      return {
        success: true,
        data: formatted,
        pagination: {
          page,
          limit,
          total: count,
          totalPages: Math.ceil((count || 0) / limit),
        },
      };
    } catch (error) {
      console.error('Error getting sales records:', error);
      throw error;
    }
  }

  /**
   * GET SALES RECORDS BY DATE RANGE
   */
  static async getSalesRecordsByDateRange(startDate: string, endDate: string) {
    try {
      const db = getSupabaseClient();

      const { data, error } = await db
        .from('sales_records')
        .select('*')
        .gte('sale_date', startDate)
        .lte('sale_date', endDate)
        .eq('payment_status', 'paid')
        .order('sale_date', { ascending: false });

      if (error) throw error;

      const formatted = (data || []).map((r: any) => ({
        ...r,
        unit_price: Number(r.unit_price).toFixed(2),
        total_amount: Number(r.total_amount).toFixed(2),
        discount_amount: Number(r.discount_amount).toFixed(2),
        net_amount: Number(r.net_amount).toFixed(2),
      }));

      return { success: true, data: formatted, startDate, endDate };
    } catch (error) {
      console.error('Error getting sales records by range:', error);
      throw error;
    }
  }

  /**
   * GET DAILY SUMMARY
   */
  static async getDailySalesSummary(date?: string) {
    try {
      const db = getSupabaseClient();
      const target = date || new Date().toISOString().split("T")[0];

      const { data, error } = await db
        .from('daily_sales_summary')
        .select('*')
        .eq('sale_date', target)
        .single();

      if (error && error.code !== 'PGRST116') throw error;

      const result = data || null;

      if (result) {
        result.total_revenue = Number(result.total_revenue).toFixed(2);
        result.total_discount = Number(result.total_discount).toFixed(2);
        result.net_revenue = Number(result.net_revenue).toFixed(2);
        result.average_order_value = Number(result.average_order_value).toFixed(2);
      }

      return { success: true, data: result, date: target };
    } catch (error) {
      console.error('Error fetching daily summary:', error);
      throw error;
    }
  }

  /**
   * CALCULATE DAILY SUMMARY
   */
  static async calculateDailySummary(date?: string) {
    try {
      const db = getSupabaseClient();
      const target = date || new Date().toISOString().split("T")[0];

      const { data, error } = await db
        .from('sales_records')
        .select('*')
        .eq('sale_date', target)
        .eq('payment_status', 'paid');

      if (error) throw error;

      if (!data || data.length === 0) {
        return { success: true, data: null, message: "No sales today" };
      }

      const aggregated = new Map();
      const orderSet = new Set();

      let totalItems = 0;
      let totalRevenue = 0;
      let totalDiscount = 0;
      let methodBreakdown: any = {};

      data.forEach((r: any) => {
        orderSet.add(r.order_id);
        totalItems += r.quantity;
        totalRevenue += r.total_amount;
        totalDiscount += r.discount_amount;

        if (!methodBreakdown[r.payment_method]) {
          methodBreakdown[r.payment_method] = 0;
        }
        methodBreakdown[r.payment_method] += r.total_amount;

        if (!aggregated.has(r.menu_item_id)) {
          aggregated.set(r.menu_item_id, {
            menu_item_id: r.menu_item_id,
            menu_item_name: r.menu_item_name,
            quantity: 0,
          });
        }
        aggregated.get(r.menu_item_id).quantity += r.quantity;
      });

      const topItem = Array.from(aggregated.values())
        .sort((a: any, b: any) => b.quantity - a.quantity)[0];

      const summary = {
        sale_date: target,
        total_orders: orderSet.size,
        total_items_sold: totalItems,
        total_revenue: totalRevenue.toFixed(2),
        total_discount: totalDiscount.toFixed(2),
        net_revenue: (totalRevenue - totalDiscount).toFixed(2),
        cash_sales: (methodBreakdown['cash'] || 0).toFixed(2),
        gcash_sales: (methodBreakdown['gcash'] || 0).toFixed(2),
        card_sales: (methodBreakdown['card'] || 0).toFixed(2),
        paymongo_sales: (methodBreakdown['paymongo'] || 0).toFixed(2),
        average_order_value: (totalRevenue / orderSet.size).toFixed(2),
        top_selling_item_id: topItem?.menu_item_id || null,
        top_selling_item_name: topItem?.menu_item_name || null,
        top_selling_item_qty: topItem?.quantity || 0,
      };

      return { success: true, data: summary };
    } catch (error) {
      console.error('Error calculating summary:', error);
      throw error;
    }
  }

  /**
   * REVENUE ANALYTICS
   */
  static async getRevenueAnalytics(startDate: string, endDate: string) {
    try {
      const db = getSupabaseClient();

      const { data, error } = await db
        .from('sales_records')
        .select('sale_date, payment_method, payment_status, total_amount, discount_amount')
        .gte('sale_date', startDate)
        .lte('sale_date', endDate);

      if (error) throw error;

      const byDate: any = {};
      const byMethod: any = {};

      let totalRevenue = 0;
      let totalDiscount = 0;

      data.forEach((r: any) => {
        if (r.payment_status !== "paid") return;

        totalRevenue += r.total_amount;
        totalDiscount += r.discount_amount;

        if (!byDate[r.sale_date]) {
          byDate[r.sale_date] = { revenue: 0, discount: 0, net: 0 };
        }
        byDate[r.sale_date].revenue += r.total_amount;
        byDate[r.sale_date].discount += r.discount_amount;
        byDate[r.sale_date].net = byDate[r.sale_date].revenue - byDate[r.sale_date].discount;

        if (!byMethod[r.payment_method]) byMethod[r.payment_method] = 0;
        byMethod[r.payment_method] += r.total_amount;
      });

      return {
        success: true,
        summary: {
          startDate,
          endDate,
          totalRevenue: totalRevenue.toFixed(2),
          totalDiscount: totalDiscount.toFixed(2),
          netRevenue: (totalRevenue - totalDiscount).toFixed(2),
        },
        byDate: Object.fromEntries(
          Object.entries(byDate).map(([d, v]: any) => [
            d,
            {
              revenue: v.revenue.toFixed(2),
              discount: v.discount.toFixed(2),
              net: v.net.toFixed(2),
            },
          ])
        ),
        byPaymentMethod: Object.fromEntries(
          Object.entries(byMethod).map(([m, v]: any) => [
            m,
            Number(v).toFixed(2),
          ])
        ),
      };
    } catch (error) {
      console.error('Error getting revenue analytics:', error);
      throw error;
    }
  }
}
