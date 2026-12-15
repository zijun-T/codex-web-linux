package com.zijun.codexmobile;

import android.content.Context;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.BaseAdapter;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/** Renders the saved channels as cards with edit/delete actions. */
public final class ChannelAdapter extends BaseAdapter {

    public interface Listener {
        void onEdit(int position);

        void onDelete(int position);
    }

    private final LayoutInflater inflater;
    private final Listener listener;
    private final List<Channel> items = new ArrayList<>();
    private String selectedUrl;

    public ChannelAdapter(Context context, Listener listener) {
        this.inflater = LayoutInflater.from(context);
        this.listener = listener;
    }

    public void setItems(List<Channel> channels) {
        items.clear();
        items.addAll(channels);
        notifyDataSetChanged();
    }

    public void setSelectedUrl(String url) {
        this.selectedUrl = url;
        notifyDataSetChanged();
    }

    @Override
    public int getCount() {
        return items.size();
    }

    @Override
    public Channel getItem(int position) {
        return items.get(position);
    }

    @Override
    public long getItemId(int position) {
        return position;
    }

    @Override
    public boolean hasStableIds() {
        return false;
    }

    @Override
    public View getView(int position, View convertView, ViewGroup parent) {
        final ViewHolder holder;
        if (convertView == null) {
            convertView = inflater.inflate(R.layout.item_channel, parent, false);
            holder = new ViewHolder();
            holder.name = convertView.findViewById(R.id.channel_name);
            holder.url = convertView.findViewById(R.id.channel_url);
            holder.badge = convertView.findViewById(R.id.channel_badge);
            holder.edit = convertView.findViewById(R.id.button_edit);
            holder.delete = convertView.findViewById(R.id.button_delete);
            convertView.setTag(holder);
        } else {
            holder = (ViewHolder) convertView.getTag();
        }

        final Channel channel = items.get(position);
        holder.name.setText(channel.name);
        holder.url.setText(channel.url);
        holder.badge.setVisibility(channel.url.equals(selectedUrl) ? View.VISIBLE : View.GONE);
        holder.edit.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                listener.onEdit(position);
            }
        });
        holder.delete.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                listener.onDelete(position);
            }
        });
        return convertView;
    }

    private static final class ViewHolder {
        TextView name;
        TextView url;
        TextView badge;
        TextView edit;
        TextView delete;
    }
}
